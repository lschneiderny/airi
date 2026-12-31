import type { Buffer } from 'node:buffer'
import type { ChildProcess } from 'node:child_process'

import type { QaMacArgs, QaMacConfig, QaMacLease, QaMacPaths, TartVmEntry } from './qa-mac-plan'

import process from 'node:process'

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { accessSync, chmodSync, constants, copyFileSync, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statfsSync, writeFileSync } from 'node:fs'
import { cpus, homedir, totalmem } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { errorMessageFrom } from '@moeru/std'
import { format } from 'date-fns'

import { loadQaEnv } from '../../packages/qa-tools/src/env/load'
import { repoRoot } from './lib/git'
import {
  checkFreeSpace,
  checkQaMacPlatform,
  ephemeralVmName,
  leaseFilePath,
  matchesEphemeralFilter,
  parseQaMacArgs,
  parseQaMacLease,
  parseTartList,
  planOrphanReap,
  qaMacPaths,
  qaMacUsage,
  resolveQaMacConfig,
  shouldUseSuspendable,
  stagingDirPath,
  tartRunArgs,
  tartSetArgs,
} from './qa-mac-plan'

const macScriptsDir = fileURLToPath(new URL('../../packages/qa-tools/scripts/macos', import.meta.url))
const netBlackholeLauncher = join(macScriptsDir, 'net-blackhole-launcher.py')
const guestRunnerScript = join(macScriptsDir, 'guest-runner.mjs')
const axHelperScript = join(macScriptsDir, 'ax-macos.py')
const pointerHelperScript = join(macScriptsDir, 'mac-pointer.py')
const basePolishScript = join(macScriptsDir, 'base-polish.sh')

/** Extra lease grace beyond `--timeout` so the reaper never races a live teardown. */
const leaseGraceMs = 60_000

/** Shell snippet executed inside the guest to locate the AppleVirtIOFS automount path. */
const guestMountLookup = `MNT=""; for i in $(seq 1 60); do MNT="$(mount | sed -nE 's/^.+ on (.+) \\((AppleVirtIOFS|virtiofs)[,)].*/\\1/p' | head -n 1)"; [ -n "$MNT" ] && [ -d "$MNT/out" ] && break; sleep 0.5; done`

function fail(message: string, code = 1): never {
  console.error(`qa:mac: ${message}`)
  process.exit(code)
}

function tartEnv(config: QaMacConfig): NodeJS.ProcessEnv {
  return config.tartHome ? { ...process.env, TART_HOME: config.tartHome } : { ...process.env }
}

function tartRootDir(config: QaMacConfig): string {
  return config.tartHome ?? join(homedir(), '.tart')
}

function savedStatePath(config: QaMacConfig, vmName: string): string {
  return join(tartRootDir(config), 'vms', vmName, 'state.vzvmsave')
}

function hasExecutable(binary: string): boolean {
  const candidates = binary.includes('/') ? [binary] : (process.env.PATH ?? '').split(delimiter).filter(Boolean).map(dir => join(dir, binary))
  return candidates.some((file) => {
    try {
      accessSync(file, constants.X_OK)
      return true
    }
    catch {
      return false
    }
  })
}

/** Checks both PID liveness and that the live command line still belongs to `qa-mac`, guarding against PID reuse. */
function isQaMacOwnerAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
  }
  catch {
    return false
  }
  const ps = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000 })
  if (ps.status !== 0)
    return false
  const cmd = ps.stdout.trim()
  return Boolean(cmd && /qa-mac\.ts/.test(cmd))
}

function tartExecSync(config: QaMacConfig, args: string[], options: { timeoutMs?: number, inherit?: boolean } = {}): { status: number, stdout: string, stderr: string } {
  const result = spawnSync(config.tartBin, args, {
    env: tartEnv(config),
    encoding: 'utf8',
    stdio: options.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
    timeout: options.timeoutMs ?? 60_000,
  })
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

interface AsyncExecResult {
  status: number | null
  signal: NodeJS.Signals | null
  timedOut: boolean
  stdout: string
  stderr: string
}

/**
 * Runs `tart exec` asynchronously so Node's signal handlers (`SIGINT`/`SIGTERM`/`SIGHUP`) fire immediately rather than
 * blocking inside `spawnSync`.
 */
function runTartExecAsync(
  config: QaMacConfig,
  args: string[],
  timeoutMs: number,
  onSpawn?: (child: ChildProcess) => void,
): Promise<AsyncExecResult> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(config.tartBin, args, {
      env: tartEnv(config),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    onSpawn?.(child)
    let stdout = ''
    let stderr = ''
    let timedOut = false

    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGTERM')
      setTimeout(() => {
        if (child.exitCode === null)
          child.kill('SIGKILL')
      }, 3_000).unref()
    }, timeoutMs)

    child.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.once('close', (status, signal) => {
      clearTimeout(timer)
      resolveRun({ status, signal, timedOut, stdout, stderr })
    })
  })
}

function listVms(config: QaMacConfig): TartVmEntry[] {
  const res = tartExecSync(config, ['list', '--format', 'json'], { timeoutMs: 30_000 })
  if (res.status !== 0)
    throw new Error(`tart list failed: ${res.stderr.trim() || `exit ${res.status}`}`)
  return parseTartList(res.stdout)
}

function readLeases(paths: QaMacPaths): Map<string, QaMacLease | null> {
  const leases = new Map<string, QaMacLease | null>()
  if (!existsSync(paths.leasesDir))
    return leases
  for (const file of readdirSync(paths.leasesDir)) {
    if (!file.endsWith('.json'))
      continue
    const vmName = file.slice(0, -'.json'.length)
    try {
      leases.set(vmName, parseQaMacLease(readFileSync(join(paths.leasesDir, file), 'utf8')))
    }
    catch {
      leases.set(vmName, null)
    }
  }
  return leases
}

function writeLease(paths: QaMacPaths, lease: QaMacLease) {
  mkdirSync(paths.leasesDir, { recursive: true })
  const target = leaseFilePath(paths, lease.vmName)
  const tmp = `${target}.tmp`
  writeFileSync(tmp, `${JSON.stringify(lease, null, 2)}\n`)
  execFileSync('mv', ['-f', tmp, target])
}

function removeLease(paths: QaMacPaths, vmName: string) {
  rmSync(leaseFilePath(paths, vmName), { force: true })
}

function stopAndDeleteVm(config: QaMacConfig, paths: QaMacPaths, vmName: string, running: boolean, stagingDir?: string) {
  if (running)
    tartExecSync(config, ['stop', vmName], { timeoutMs: 45_000 })
  tartExecSync(config, ['delete', vmName], { timeoutMs: 30_000 })
  removeLease(paths, vmName)
  rmSync(stagingDir ?? stagingDirPath(paths, vmName), { recursive: true, force: true })
}

/** Reaps any ephemeral VM whose owner exited, whose lease expired, or that has no lease. Never touches the base VM. */
function sweepOrphans(config: QaMacConfig, paths: QaMacPaths, quiet = false): { reaped: number, live: Array<{ vmName: string, ownerPid: number }> } {
  const vms = listVms(config)
  const leases = readLeases(paths)
  const plan = planOrphanReap(vms, leases, isQaMacOwnerAlive, Date.now())
  for (const orphan of plan.orphans) {
    if (!quiet)
      console.info(`qa:mac: reaping orphaned VM ${orphan.vmName} (${orphan.reason})`)
    stopAndDeleteVm(config, paths, orphan.vmName, orphan.running, orphan.stagingDir)
  }
  for (const stale of plan.staleLeases)
    removeLease(paths, stale)
  return { reaped: plan.orphans.length, live: plan.live.map(({ vmName, ownerPid }) => ({ vmName, ownerPid })) }
}

function existingPathForStatfs(candidate: string): string {
  let current = resolve(candidate)
  while (!existsSync(current)) {
    const parent = dirname(current)
    if (parent === current)
      return homedir()
    current = parent
  }
  return current
}

function freeSpaceBytes(targetPath: string): number {
  const stats = statfsSync(existingPathForStatfs(targetPath))
  return stats.bavail * stats.bsize
}

/** Atomically acquires the single-VM run lock (`O_CREAT | O_EXCL`) to avoid starving 16 GB Apple Silicon hosts. */
function acquireLock(paths: QaMacPaths, vmName: string): () => void {
  mkdirSync(paths.stateDir, { recursive: true })
  const payload = `${JSON.stringify({ pid: process.pid, vmName, acquiredAtMs: Date.now() }, null, 2)}\n`

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(paths.lockFile, payload, { flag: 'wx' })
      return () => {
        try {
          if (existsSync(paths.lockFile)) {
            const current = JSON.parse(readFileSync(paths.lockFile, 'utf8')) as { pid?: number }
            if (current.pid === process.pid)
              rmSync(paths.lockFile, { force: true })
          }
        }
        catch {}
      }
    }
    catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST')
        throw error
      let holderPid: number | undefined
      let holderVm: string | undefined
      try {
        const existing = JSON.parse(readFileSync(paths.lockFile, 'utf8')) as { pid?: number, vmName?: string }
        holderPid = typeof existing.pid === 'number' ? existing.pid : undefined
        holderVm = existing.vmName
      }
      catch {}
      if (holderPid !== undefined && isQaMacOwnerAlive(holderPid))
        fail(`another qa:mac run is active (pid ${holderPid}, VM ${holderVm ?? 'unknown'}). Wait for it or run: pnpm qa:mac down`, 2)
      rmSync(paths.lockFile, { force: true })
    }
  }
  fail(`could not acquire lock at ${paths.lockFile}`, 2)
}

async function waitForTartExec(config: QaMacConfig, vmName: string, child: ChildProcess, bootTimeoutSeconds: number, logPath: string): Promise<void> {
  const deadline = Date.now() + bootTimeoutSeconds * 1000
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      const tail = existsSync(logPath) ? readFileSync(logPath, 'utf8').slice(-2000) : ''
      throw new Error(`tart run exited early (code ${child.exitCode ?? child.signalCode}). Log: ${logPath}\n${tail}`)
    }
    const probe = await runTartExecAsync(config, ['exec', vmName, 'true'], 5_000)
    if (probe.status === 0)
      return
    await sleep(500)
  }
  throw new Error(`VM ${vmName} did not answer tart exec within ${bootTimeoutSeconds}s. Log: ${logPath}`)
}

/**
 * Spawns `tart run`. When `offline` is true, routes through `net-blackhole-launcher.py` with an open `stdin` pipe:
 * if this Node process dies (including `SIGKILL`), the OS delivers EOF on `stdin` and the launcher immediately kills
 * the `tart` process group.
 */
function spawnTartRun(config: QaMacConfig, runArgs: string[], offline: boolean, logPath: string): ChildProcess {
  const logStream = createWriteStream(logPath)
  const child = offline
    ? spawn('/usr/bin/python3', ['-I', netBlackholeLauncher, config.tartBin, ...runArgs], { env: tartEnv(config), stdio: ['pipe', 'pipe', 'pipe'] })
    : spawn(config.tartBin, runArgs, { env: tartEnv(config), stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout?.pipe(logStream)
  child.stderr?.pipe(logStream)
  child.once('close', () => logStream.end())
  return child
}

async function stopChildVm(config: QaMacConfig, vmName: string, child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null)
    return
  tartExecSync(config, ['stop', vmName], { timeoutMs: 30_000 })
  const exited = await Promise.race([
    new Promise<boolean>(resolveExit => child.once('close', () => resolveExit(true))),
    sleep(15_000).then(() => false),
  ])
  if (!exited && child.exitCode === null) {
    // Closing stdin triggers the launcher's process-group termination before SIGKILLing the launcher itself.
    child.stdin?.end()
    child.kill('SIGTERM')
    const afterTerm = await Promise.race([
      new Promise<boolean>(resolveExit => child.once('close', () => resolveExit(true))),
      sleep(5_000).then(() => false),
    ])
    if (!afterTerm && child.exitCode === null) {
      child.kill('SIGKILL')
      await Promise.race([
        new Promise<void>(resolveExit => child.once('close', () => resolveExit())),
        sleep(3_000),
      ])
    }
  }
}

/** Last-gasp capture taken from the host before teardown when a guest run times out or fails without a report. */
async function captureLastGaspDiagnostics(config: QaMacConfig, vmName: string, outDir: string, reason: string): Promise<void> {
  const script = `${guestMountLookup}; [ -n "$MNT" ] || exit 0; screencapture -x "$MNT/out/timeout.png" 2>/dev/null || true; ps -eo pid,ppid,pcpu,rss,comm > "$MNT/out/timeout-ps.txt" 2>/dev/null || true`
  await runTartExecAsync(config, ['exec', vmName, 'bash', '-lc', script], 10_000).catch(() => {})
  const reportPath = join(outDir, 'report.json')
  if (!existsSync(reportPath)) {
    const report = {
      pass: false,
      timedOut: true,
      failures: [reason],
      diagnostics: {
        screenshot: existsSync(join(outDir, 'timeout.png')) ? 'timeout.png' : null,
        psFile: existsSync(join(outDir, 'timeout-ps.txt')) ? 'timeout-ps.txt' : null,
      },
    }
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`)
  }
}

function cmdDoctor(config: QaMacConfig, paths: QaMacPaths): number {
  let ok = true
  const row = (status: 'OK' | 'WARN' | 'FAIL', label: string, detail: string) => {
    if (status === 'FAIL')
      ok = false
    console.info(`  [${status}] ${label}: ${detail}`)
  }

  console.info('qa:mac doctor')
  row('OK', 'platform', `${process.platform} ${process.arch} (${cpus().length} cores, ${Math.round(totalmem() / (1024 ** 3))} GiB RAM)`)

  const tartFound = hasExecutable(config.tartBin)
  if (!tartFound) {
    row('FAIL', 'tart', `${config.tartBin} not found. Install via \`brew install openai/tools/tart\` or set AIRI_QA_MAC_TART`)
    return 1
  }
  const versionRes = tartExecSync(config, ['--version'], { timeoutMs: 10_000 })
  row(versionRes.status === 0 ? 'OK' : 'FAIL', 'tart', `${config.tartBin} (${versionRes.stdout.trim() || 'unknown version'})`)

  const root = tartRootDir(config)
  const space = checkFreeSpace(freeSpaceBytes(root), config.minFreeGiB)
  row(space.ok ? 'OK' : 'FAIL', 'storage', `${root} (${space.freeGiB} GiB free, floor ${config.minFreeGiB} GiB)`)

  const vms = listVms(config)
  const base = vms.find(vm => vm.source === 'local' && vm.name === config.baseVm)
  if (base) {
    const hasSaved = existsSync(savedStatePath(config, base.name))
    row('OK', 'base-vm', `${base.name} (${base.state}, ${base.sizeGb ?? '?'} GB, ${hasSaved ? 'suspended snapshot ready' : 'cold boot'})`)
  }
  else {
    row('FAIL', 'base-vm', `"${config.baseVm}" not found. Create it once with: pnpm qa:mac setup`)
  }

  const leases = readLeases(paths)
  const reap = planOrphanReap(vms, leases, isQaMacOwnerAlive, Date.now())
  if (reap.orphans.length > 0)
    row('WARN', 'ephemeral-vms', `${reap.orphans.length} orphaned ephemeral VM(s) found; run \`pnpm qa:mac down\` to remove them`)
  else if (reap.live.length > 0)
    row('OK', 'ephemeral-vms', `${reap.live.length} active run(s): ${reap.live.map(entry => `${entry.vmName} (pid ${entry.ownerPid})`).join(', ')}`)
  else
    row('OK', 'ephemeral-vms', 'none')

  return ok ? 0 : 1
}

function cmdStatus(config: QaMacConfig, paths: QaMacPaths): number {
  const vms = listVms(config)
  const base = vms.find(vm => vm.source === 'local' && vm.name === config.baseVm)
  const leases = readLeases(paths)
  const reap = planOrphanReap(vms, leases, isQaMacOwnerAlive, Date.now())
  const space = checkFreeSpace(freeSpaceBytes(tartRootDir(config)), config.minFreeGiB)
  const hasSaved = base ? existsSync(savedStatePath(config, base.name)) : false

  console.info(`qa:mac status (storage: ${tartRootDir(config)}, ${space.freeGiB} GiB free)`)
  console.info(`  base VM "${config.baseVm}": ${base ? `${base.state} (${base.sizeGb ?? '?'} GB, ${hasSaved ? 'suspended snapshot' : 'cold boot'})` : 'missing'}`)
  console.info(`  active ephemeral VMs: ${reap.live.length ? reap.live.map(e => `${e.vmName} (pid ${e.ownerPid})`).join(', ') : 'none'}`)
  console.info(`  orphaned ephemeral VMs: ${reap.orphans.length ? reap.orphans.map(e => `${e.vmName} (${e.reason})`).join(', ') : 'none'}`)
  return base ? 0 : 1
}

function cmdDown(config: QaMacConfig, paths: QaMacPaths, nameFilter?: string): number {
  const vms = listVms(config)
  const leases = readLeases(paths)
  const targets = vms.filter(vm => vm.source === 'local' && matchesEphemeralFilter(vm.name, nameFilter))
  for (const vm of targets) {
    const lease = leases.get(vm.name)
    console.info(`qa:mac: removing ${vm.name} (${vm.state})`)
    stopAndDeleteVm(config, paths, vm.name, vm.running, lease?.stagingDir)
  }
  for (const vmName of leases.keys()) {
    if (matchesEphemeralFilter(vmName, nameFilter))
      removeLease(paths, vmName)
  }
  if (!nameFilter)
    rmSync(paths.lockFile, { force: true })
  console.info(targets.length ? `qa:mac: removed ${targets.length} ephemeral VM(s).` : 'qa:mac: no ephemeral VMs to remove.')
  return 0
}

async function cmdSetup(config: QaMacConfig, paths: QaMacPaths, args: QaMacArgs): Promise<number> {
  if (config.tartHome)
    mkdirSync(config.tartHome, { recursive: true })
  const space = checkFreeSpace(freeSpaceBytes(tartRootDir(config)), config.minFreeGiB)
  if (!space.ok)
    fail(space.message, 2)

  const vms = listVms(config)
  const existing = vms.find(vm => vm.source === 'local' && vm.name === config.baseVm)
  if (existing && !args.force) {
    console.info(`qa:mac: base VM "${config.baseVm}" already exists (${existing.state}). Pass --force to replace it.`)
    return 0
  }
  if (existing && args.force) {
    if (existing.running)
      tartExecSync(config, ['stop', config.baseVm], { timeoutMs: 45_000 })
    const del = tartExecSync(config, ['delete', config.baseVm], { timeoutMs: 30_000 })
    if (del.status !== 0)
      fail(`could not delete existing base VM "${config.baseVm}": ${del.stderr.trim()}`)
  }

  console.info(`qa:mac: cloning ${args.image} -> ${config.baseVm} (first pull downloads the OCI image once)...`)
  const clone = tartExecSync(config, ['clone', args.image, config.baseVm], { inherit: true, timeoutMs: 3_600_000 })
  if (clone.status !== 0)
    fail(`tart clone failed with exit ${clone.status}`)

  const setRes = tartExecSync(config, tartSetArgs(config.baseVm, config), { timeoutMs: 30_000 })
  if (setRes.status !== 0)
    fail(`tart set failed: ${setRes.stderr.trim()}`)

  const polishStage = join(paths.stagingRoot, `setup-${process.pid}`)
  const polishOut = join(paths.stagingRoot, `setup-out-${process.pid}`)
  mkdirSync(polishStage, { recursive: true })
  mkdirSync(polishOut, { recursive: true })
  const logPath = join(polishOut, 'setup-boot.log')

  try {
    // Pass 1: boot offline, apply polish (including loginwindow saved-state wipe), then shut down cleanly.
    console.info(`qa:mac: polishing "${config.baseVm}" (clean desktop, ScreenCapture approval, offline NIC)...`)
    const polishChild = spawnTartRun(config, tartRunArgs({
      vmName: config.baseVm,
      stageDir: polishStage,
      outDir: polishOut,
      windowed: false,
      audio: false,
      offline: true,
      ephemeralDisk: false,
    }), true, logPath)
    try {
      await waitForTartExec(config, config.baseVm, polishChild, 120, logPath)
      const polishRes = spawnSync(config.tartBin, ['exec', '-i', config.baseVm, 'bash', '-s'], {
        env: tartEnv(config),
        input: readFileSync(basePolishScript, 'utf8'),
        encoding: 'utf8',
        timeout: 60_000,
      })
      if (polishRes.status !== 0)
        throw new Error(`base polish failed (exit ${polishRes.status}): ${polishRes.stderr.trim() || polishRes.stdout.trim()}`)
    }
    finally {
      await stopChildVm(config, config.baseVm, polishChild)
    }

    // Pass 2: boot the freshly polished VM with `--suspendable` and save a clean logged-in RAM snapshot
    // so ephemeral clones resume in seconds instead of cold-booting.
    if (!args.noSuspend) {
      console.info(`qa:mac: capturing suspended snapshot for "${config.baseVm}"...`)
      const suspLogPath = join(polishOut, 'setup-suspend.log')
      const suspChild = spawnTartRun(config, tartRunArgs({
        vmName: config.baseVm,
        stageDir: polishStage,
        outDir: polishOut,
        windowed: false,
        audio: false,
        suspendable: true,
        offline: true,
        // Must match `cmdRun`'s root-disk options so Apple VZ restores `state.vzvmsave` without a config mismatch.
        ephemeralDisk: true,
      }), true, suspLogPath)
      try {
        await waitForTartExec(config, config.baseVm, suspChild, 120, suspLogPath)
        // Wait for VirtioFS automount and close any login-restored Terminal window before suspending.
        await runTartExecAsync(config, ['exec', config.baseVm, 'bash', '-lc', `${guestMountLookup}; [ -n "$MNT" ]; pkill -x Terminal 2>/dev/null || true`], 30_000)
        const suspendRes = tartExecSync(config, ['suspend', config.baseVm], { timeoutMs: 60_000 })
        if (suspendRes.status !== 0)
          throw new Error(`tart suspend failed: ${suspendRes.stderr.trim()}`)
        await Promise.race([
          new Promise<void>(resolveExit => suspChild.once('close', () => resolveExit())),
          sleep(20_000),
        ])
      }
      finally {
        if (suspChild.exitCode === null)
          await stopChildVm(config, config.baseVm, suspChild)
      }
    }
  }
  finally {
    rmSync(polishStage, { recursive: true, force: true })
    rmSync(polishOut, { recursive: true, force: true })
  }

  const modeNote = args.noSuspend ? 'cold boot' : 'suspended snapshot ready'
  console.info(`qa:mac: golden base VM "${config.baseVm}" is ready (${config.cpu} vCPU, ${config.memoryMb} MB RAM, ${config.display}, ${modeNote}).`)
  return 0
}

function resolveArtifact(root: string, args: QaMacArgs): { kind: 'app' | 'dmg', path: string } {
  if (args.appPath) {
    const resolved = resolve(args.appPath)
    if (!existsSync(resolved))
      fail(`--app path does not exist: ${resolved}`, 2)
    return { kind: 'app', path: resolved }
  }
  if (args.dmgPath) {
    const resolved = resolve(args.dmgPath)
    if (!existsSync(resolved))
      fail(`--dmg path does not exist: ${resolved}`, 2)
    return { kind: 'dmg', path: resolved }
  }
  const defaultApp = join(root, 'apps/stage-tamagotchi/dist/mac-arm64/airi.app')
  if (existsSync(defaultApp))
    return { kind: 'app', path: defaultApp }
  fail(`no packaged app found at ${defaultApp}. Build one with \`pnpm -F @proj-airi/stage-tamagotchi build:unpack\` or pass --app / --dmg.`, 2)
}

async function bootClone(options: {
  config: QaMacConfig
  vmName: string
  stageDir: string
  outDir: string
  args: QaMacArgs
  tartLogPath: string
}): Promise<{ child: ChildProcess, bootSeconds: string, resumed: boolean }> {
  const { config, vmName, stageDir, outDir, args, tartLogPath } = options
  const cloneSavedState = savedStatePath(config, vmName)
  const useSuspend = shouldUseSuspendable({ audio: args.audio, hasSavedState: existsSync(cloneSavedState) })

  // `--audio` is incompatible with saved VM state; discard the clone's copy so it cold-boots cleanly.
  if (args.audio && existsSync(cloneSavedState))
    rmSync(cloneSavedState, { force: true })

  const bootStart = performance.now()
  const child = spawnTartRun(config, tartRunArgs({
    vmName,
    stageDir,
    outDir,
    windowed: args.windowed,
    audio: args.audio,
    suspendable: useSuspend,
    offline: true,
    ephemeralDisk: true,
  }), true, tartLogPath)

  try {
    await waitForTartExec(config, vmName, child, args.bootTimeoutSeconds, tartLogPath)
    return { child, bootSeconds: ((performance.now() - bootStart) / 1000).toFixed(2), resumed: useSuspend }
  }
  catch (error) {
    await stopChildVm(config, vmName, child)
    if (!useSuspend)
      throw error

    // Apple Virtualization encrypts `state.vzvmsave` with a Secure Enclave key, so restore fails with
    // `VZErrorDomain Code=12` whenever the host screen is locked or after a host macOS update.
    // Discard the clone's saved state copy and fall back once to a clean cold boot.
    console.warn(`qa:mac: suspended resume failed (${errorMessageFrom(error) ?? 'unknown error'}); falling back to cold boot (this is expected when the host screen is locked, or after a macOS update).`)
    rmSync(cloneSavedState, { force: true })
    const coldStart = performance.now()
    const coldChild = spawnTartRun(config, tartRunArgs({
      vmName,
      stageDir,
      outDir,
      windowed: args.windowed,
      audio: args.audio,
      suspendable: false,
      offline: true,
      ephemeralDisk: true,
    }), true, tartLogPath)
    try {
      await waitForTartExec(config, vmName, coldChild, args.bootTimeoutSeconds, tartLogPath)
      return { child: coldChild, bootSeconds: ((performance.now() - coldStart) / 1000).toFixed(2), resumed: false }
    }
    catch (coldError) {
      await stopChildVm(config, vmName, coldChild)
      throw coldError
    }
  }
}

async function cmdRun(root: string, config: QaMacConfig, paths: QaMacPaths, args: QaMacArgs): Promise<number> {
  sweepOrphans(config, paths)

  const storageSpace = checkFreeSpace(freeSpaceBytes(tartRootDir(config)), config.minFreeGiB)
  if (!storageSpace.ok)
    fail(storageSpace.message, 2)

  const vms = listVms(config)
  if (!vms.some(vm => vm.source === 'local' && vm.name === config.baseVm))
    fail(`base VM "${config.baseVm}" does not exist. Run \`pnpm qa:mac setup\` first.`, 2)

  const artifact = resolveArtifact(root, args)
  if (args.scriptPath && !existsSync(resolve(args.scriptPath)))
    fail(`--script does not exist: ${resolve(args.scriptPath)}`, 2)

  const now = new Date()
  const vmName = ephemeralVmName(args.name, process.pid, now.getTime())
  const releaseLock = acquireLock(paths, vmName)

  const stageDir = config.tartHome ? join(config.tartHome, '.airi-qa-staging', vmName) : stagingDirPath(paths, vmName)
  const outDir = resolve(args.outDir ?? join(root, '.temp/qa', `mac-${format(now, 'yyyyMMdd-HHmmss')}-${args.name}`))
  const outSpace = checkFreeSpace(freeSpaceBytes(outDir), 2)
  if (!outSpace.ok) {
    releaseLock()
    fail(`output directory volume is low on space: ${outSpace.message}`, 2)
  }

  mkdirSync(stageDir, { recursive: true })
  mkdirSync(outDir, { recursive: true })

  let vmChild: ChildProcess | undefined
  let execChild: ChildProcess | undefined
  let interrupted = false
  let cleaned = false

  const cleanup = async () => {
    if (cleaned)
      return
    cleaned = true
    try {
      if (execChild && execChild.exitCode === null)
        execChild.kill('SIGTERM')
      if (vmChild)
        await stopChildVm(config, vmName, vmChild)
      stopAndDeleteVm(config, paths, vmName, false, stageDir)
    }
    finally {
      releaseLock()
    }
  }

  const onSignal = (signal: NodeJS.Signals) => {
    interrupted = true
    console.error(`qa:mac: received ${signal}; stopping and deleting ${vmName}...`)
    void cleanup().finally(() => process.exit(130))
  }
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.on(sig, onSignal)

  try {
    // Stage read-only inputs: guest helpers, custom script if any, and APFS-cloned packaged artifact.
    copyFileSync(guestRunnerScript, join(stageDir, 'guest-runner.mjs'))
    copyFileSync(axHelperScript, join(stageDir, 'ax-macos.py'))
    copyFileSync(pointerHelperScript, join(stageDir, 'mac-pointer.py'))
    if (args.scriptPath) {
      const stagedScript = join(stageDir, 'custom-script')
      copyFileSync(resolve(args.scriptPath), stagedScript)
      chmodSync(stagedScript, 0o755)
    }
    if (artifact.kind === 'app') {
      // `cp -cR` uses APFS CoW when same volume and falls back cleanly with plain `cp -R`.
      const cow = spawnSync('cp', ['-cR', artifact.path, join(stageDir, 'AIRI.app')], { stdio: 'ignore' })
      if (cow.status !== 0)
        execFileSync('cp', ['-R', artifact.path, join(stageDir, 'AIRI.app')])
    }
    else {
      copyFileSync(artifact.path, join(stageDir, 'AIRI.dmg'))
    }

    const cloneStart = performance.now()
    const clone = tartExecSync(config, ['clone', config.baseVm, vmName], { timeoutMs: 60_000 })
    if (clone.status !== 0)
      throw new Error(`tart clone failed: ${clone.stderr.trim()}`)
    const cloneSeconds = ((performance.now() - cloneStart) / 1000).toFixed(2)

    writeLease(paths, {
      vmName,
      name: args.name,
      ownerPid: process.pid,
      startedAtMs: now.getTime(),
      expiresAtMs: now.getTime() + args.timeoutSeconds * 1000 + leaseGraceMs,
      stagingDir: stageDir,
    })

    const tartLogPath = join(outDir, 'tart-run.log')
    const runStart = performance.now()
    console.info(`qa:mac: cloned ${config.baseVm} -> ${vmName} in ${cloneSeconds}s; starting...`)
    const booted = await bootClone({ config, vmName, stageDir, outDir, args, tartLogPath })
    vmChild = booted.child
    console.info(`qa:mac: guest ${booted.resumed ? 'resumed' : 'booted'} in ${booted.bootSeconds}s; running ${args.scriptPath ? 'custom script' : args.scenario}...`)

    const remainingMs = Math.max(15_000, args.timeoutSeconds * 1000 - Math.round(performance.now() - runStart))
    const mode = args.scriptPath ? 'script' : (args.scenario ?? 'smoke')
    const guestCmd = [
      'bash',
      '-lc',
      `source ~/.zprofile 2>/dev/null || true; export PATH="/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:$PATH"; ${guestMountLookup}; [ -n "$MNT" ] && [ -f "$MNT/in/guest-runner.mjs" ] || { echo "VirtioFS mount not ready; mounts:" >&2; mount >&2; exit 1; }; exec node "$MNT/in/guest-runner.mjs" --mode ${mode}${args.blackBox ? ' --black-box' : ''}`,
    ]
    const execRes = await runTartExecAsync(config, ['exec', vmName, ...guestCmd], remainingMs, (spawned) => {
      execChild = spawned
    })

    if (execRes.stdout.trim())
      console.info(execRes.stdout.trim())
    if (execRes.stderr.trim())
      console.error(execRes.stderr.trim())

    if (execRes.timedOut && !interrupted) {
      const reason = `guest run exceeded --timeout (${args.timeoutSeconds}s)`
      console.error(`qa:mac: ${reason}; capturing last-gasp diagnostics before teardown...`)
      await captureLastGaspDiagnostics(config, vmName, outDir, reason)
    }
    else if ((execRes.status ?? 1) !== 0 && !interrupted && !existsSync(join(outDir, 'report.json'))) {
      await captureLastGaspDiagnostics(config, vmName, outDir, `guest runner exited ${execRes.status ?? execRes.signal} without writing report.json`)
    }

    const exitCode = execRes.timedOut ? 124 : (execRes.status ?? 1)
    console.info(`qa:mac: evidence written to ${outDir} (exit ${exitCode}).`)
    return interrupted ? 130 : exitCode
  }
  finally {
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
      process.off(sig, onSignal)
    await cleanup()
  }
}

async function main(): Promise<number> {
  const args = parseQaMacArgs(process.argv.slice(2))
  if ('error' in args) {
    console.error(`qa:mac: ${args.error}\n\n${qaMacUsage}`)
    return 2
  }

  const host = { platform: process.platform, arch: process.arch, cpuCount: cpus().length, totalMemoryBytes: totalmem() }
  const platformVerdict = checkQaMacPlatform(host)
  if (!platformVerdict.ok) {
    console.error(`qa:mac: ${platformVerdict.message}`)
    return 2
  }

  const root = repoRoot(process.cwd())
  loadQaEnv(root)

  const config = resolveQaMacConfig(process.env, args, host)
  if ('error' in config) {
    console.error(`qa:mac: ${config.error}`)
    return 2
  }

  const paths = qaMacPaths(join(homedir(), 'Library/Caches'))

  if (args.command === 'doctor')
    return cmdDoctor(config, paths)

  if (!hasExecutable(config.tartBin))
    fail(`tart executable not found (${config.tartBin}). Run \`pnpm qa:mac doctor\` for setup instructions.`, 2)

  switch (args.command) {
    case 'status':
      return cmdStatus(config, paths)
    case 'down':
      return cmdDown(config, paths, args.nameFilter)
    case 'setup':
      return cmdSetup(config, paths, args)
    case 'run':
      return cmdRun(root, config, paths, args)
  }
}

try {
  process.exitCode = await main()
}
catch (error) {
  fail(errorMessageFrom(error) ?? 'unexpected failure')
}
