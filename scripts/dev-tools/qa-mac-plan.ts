import { join } from 'node:path'

/**
 * Pure planning, parsing, and safety rules for `pnpm qa:mac`, the macOS disposable VM QA runner built on Tart
 * (`Virtualization.framework`). All side effects (spawning Tart, filesystem mutations, signal handling) live in
 * `qa-mac.ts`.
 *
 * Every test run clones an immutable base VM (`airi-qa-base` by default) via APFS Copy-on-Write into an ephemeral VM
 * prefixed `airi-qa-ephemeral-`, boots it headlessly with an air-gapped `--net-fd` socketpair, passes inputs read-only
 * and collects outputs over VirtioFS (`--dir`), executes inside the guest's Aqua session via `tart exec` (vsock), and
 * stops and deletes the ephemeral clone on exit.
 */

export type QaMacCommand = 'doctor' | 'setup' | 'run' | 'status' | 'down'

const qaMacCommands: readonly QaMacCommand[] = ['doctor', 'setup', 'run', 'status', 'down']

export const qaMacScenarios = ['smoke', 'install-launch', 'diagnostics-cli'] as const
export type QaMacScenario = (typeof qaMacScenarios)[number]

/** Default OCI base image for `setup`: macOS 27 Golden Gate with `tart-guest-agent` and harness TCC pre-configured. */
export const defaultQaMacImage = 'ghcr.io/cirruslabs/macos-golden-gate-base:latest'

/** Default local name of the immutable golden base VM that `run` clones. */
export const defaultQaMacBase = 'airi-qa-base'

/** Default display size in macOS points. */
export const defaultQaMacDisplay = '1440x900'

/** Default free-space floor in GiB on the Tart storage volume before cloning or setting up a base VM. */
export const defaultQaMacMinFreeGiB = 20

/** Default hard wall-clock limit for a single `run` invocation in seconds. */
export const defaultQaMacTimeoutSeconds = 600

/** Default boot readiness wait in seconds. */
export const defaultQaMacBootTimeoutSeconds = 120

/** Prefix shared by every disposable VM created by `qa:mac run`. Only VMs with this prefix are ever reaped or deleted. */
export const qaMacEphemeralPrefix = 'airi-qa-ephemeral-'

/** Safe name pattern for session and VM names. */
const namePattern = /^[a-z0-9][a-z0-9-]{0,31}$/

/** Display spec accepted by `tart set --display` (`WIDTHxHEIGHT`, optional `pt`/`px` and `@PPI`). */
const displayPattern = /^\d{3,5}x\d{3,5}(?:pt|px)?(?:@\d{2,3})?$/

export const qaMacUsage = `Usage: pnpm qa:mac <command> [options]

Commands:
  doctor                               Check Apple Silicon, Tart, base VM, disk space, and stale VMs
  setup [options]                      Pull, polish, and suspend the golden base VM (one-time per host)
    --image <oci-ref>                  OCI base image (default: ${defaultQaMacImage})
    --base <name>                      Local base VM name (default: ${defaultQaMacBase})
    --cpu <n>                          vCPU count (2 to 8; auto-sized from host)
    --memory <mb>                      Memory in MB (3072 to 16384; auto-sized from host)
    --display <WxH>                    Display size (default: ${defaultQaMacDisplay})
    --no-suspend                       Keep the base VM powered off instead of saving a suspended RAM snapshot
    --force                            Replace an existing base VM of the same name
  run [options]                        Clone base VM, run a packaged macOS QA scenario, collect evidence, delete clone
    --app <path.app>                   Packaged .app bundle to install inside the guest
    --dmg <path.dmg>                   Packaged .dmg installer to mount and install inside the guest
    --scenario <name>                  Built-in scenario: ${qaMacScenarios.join(' | ')} (default: smoke)
    --script <file>                    Custom executable/script to run inside the guest (mutually exclusive with --scenario)
    --black-box                        Launch via LaunchServices without APP_REMOTE_DEBUG
    --name <name>                      Run label (default: qa)
    --base <name>                      Base VM to clone (default: ${defaultQaMacBase})
    --out <dir>                        Evidence output directory (default: .temp/qa/mac-<timestamp>-<name>)
    --windowed                         Open the VM window on the host display for interactive debugging
    --audio                            Enable virtual audio passthrough (off by default)
    --timeout <seconds>                Hard wall-clock limit (default: ${defaultQaMacTimeoutSeconds})
    --boot-timeout <seconds>           Boot wait until tart exec answers (default: ${defaultQaMacBootTimeoutSeconds})
  status [--base <name>]               Show base VM, active or stale ephemeral VMs, and storage free space
  down [--name <name>]                 Stop and delete ephemeral QA VMs (never touches the base VM)

Environment (.env.qa or shell):
  AIRI_QA_MAC_HOME                     Override TART_HOME (recommended when storing VMs on an external APFS volume)
  AIRI_QA_MAC_TART                     Path to the tart executable when it is not on PATH
  AIRI_QA_MAC_BASE                     Default base VM name
  AIRI_QA_MAC_CPU                      Default vCPU count
  AIRI_QA_MAC_MEMORY_MB                Default memory in MB
  AIRI_QA_MAC_DISPLAY                  Default display size
  AIRI_QA_MAC_MIN_FREE_GIB             Free-space floor in GiB (default: ${defaultQaMacMinFreeGiB})`

export interface QaMacArgs {
  command: QaMacCommand
  name: string
  base?: string
  image: string
  force: boolean
  noSuspend: boolean
  cpu?: number
  memoryMb?: number
  display?: string
  appPath?: string
  dmgPath?: string
  scenario?: QaMacScenario
  scriptPath?: string
  blackBox: boolean
  outDir?: string
  windowed: boolean
  audio: boolean
  timeoutSeconds: number
  bootTimeoutSeconds: number
  nameFilter?: string
}

function parseIntInRange(raw: string, flag: string, min: number, max: number): number | { error: string } {
  if (!/^\d+$/.test(raw))
    return { error: `${flag} must be an integer from ${min} to ${max}` }
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < min || value > max)
    return { error: `${flag} must be an integer from ${min} to ${max}` }
  return value
}

export function parseQaMacArgs(argv: readonly string[]): QaMacArgs | { error: string } {
  const [command, ...rest] = argv
  if (!command)
    return { error: 'missing command' }
  if (!qaMacCommands.includes(command as QaMacCommand))
    return { error: `unknown command "${command}"` }

  const args: QaMacArgs = {
    command: command as QaMacCommand,
    name: 'qa',
    image: defaultQaMacImage,
    force: false,
    noSuspend: false,
    blackBox: false,
    windowed: false,
    audio: false,
    timeoutSeconds: defaultQaMacTimeoutSeconds,
    bootTimeoutSeconds: defaultQaMacBootTimeoutSeconds,
  }

  let explicitName = false
  for (let index = 0; index < rest.length; index++) {
    const flag = rest[index]
    if (flag === '--force') {
      if (args.command !== 'setup')
        return { error: '--force is only valid with setup' }
      args.force = true
    }
    else if (flag === '--no-suspend') {
      if (args.command !== 'setup')
        return { error: '--no-suspend is only valid with setup' }
      args.noSuspend = true
    }
    else if (flag === '--black-box') {
      if (args.command !== 'run')
        return { error: '--black-box is only valid with run' }
      args.blackBox = true
    }
    else if (flag === '--windowed') {
      if (args.command !== 'run')
        return { error: '--windowed is only valid with run' }
      args.windowed = true
    }
    else if (flag === '--audio') {
      if (args.command !== 'run')
        return { error: '--audio is only valid with run' }
      args.audio = true
    }
    else if (flag === '--name' || flag === '--base' || flag === '--image' || flag === '--cpu' || flag === '--memory' || flag === '--display' || flag === '--app' || flag === '--dmg' || flag === '--scenario' || flag === '--script' || flag === '--out' || flag === '--timeout' || flag === '--boot-timeout') {
      const value = rest[++index]
      if (value === undefined)
        return { error: `${flag} needs a value` }

      if (flag === '--name') {
        if (args.command !== 'run' && args.command !== 'down')
          return { error: '--name is only valid with run or down' }
        if (!namePattern.test(value))
          return { error: `--name must match ${namePattern}` }
        args.name = value
        explicitName = true
      }
      else if (flag === '--base') {
        if (args.command !== 'setup' && args.command !== 'run' && args.command !== 'status' && args.command !== 'doctor')
          return { error: '--base is not valid with down' }
        if (!namePattern.test(value))
          return { error: `--base must match ${namePattern}` }
        if (isEphemeralVmName(value))
          return { error: `--base must not start with "${qaMacEphemeralPrefix}"` }
        args.base = value
      }
      else if (flag === '--image') {
        if (args.command !== 'setup')
          return { error: '--image is only valid with setup' }
        if (!value.trim())
          return { error: '--image cannot be empty' }
        args.image = value.trim()
      }
      else if (flag === '--cpu') {
        if (args.command !== 'setup')
          return { error: '--cpu is only valid with setup' }
        const parsed = parseIntInRange(value, '--cpu', 2, 8)
        if (typeof parsed !== 'number')
          return parsed
        args.cpu = parsed
      }
      else if (flag === '--memory') {
        if (args.command !== 'setup')
          return { error: '--memory is only valid with setup' }
        const parsed = parseIntInRange(value, '--memory', 3072, 16384)
        if (typeof parsed !== 'number')
          return parsed
        args.memoryMb = parsed
      }
      else if (flag === '--display') {
        if (args.command !== 'setup')
          return { error: '--display is only valid with setup' }
        if (!displayPattern.test(value))
          return { error: '--display must look like 1440x900 or 1920x1080' }
        args.display = value
      }
      else if (flag === '--app') {
        if (args.command !== 'run')
          return { error: '--app is only valid with run' }
        args.appPath = value
      }
      else if (flag === '--dmg') {
        if (args.command !== 'run')
          return { error: '--dmg is only valid with run' }
        args.dmgPath = value
      }
      else if (flag === '--scenario') {
        if (args.command !== 'run')
          return { error: '--scenario is only valid with run' }
        if (!qaMacScenarios.includes(value as QaMacScenario))
          return { error: `--scenario must be one of ${qaMacScenarios.join(', ')}` }
        args.scenario = value as QaMacScenario
      }
      else if (flag === '--script') {
        if (args.command !== 'run')
          return { error: '--script is only valid with run' }
        args.scriptPath = value
      }
      else if (flag === '--out') {
        if (args.command !== 'run')
          return { error: '--out is only valid with run' }
        args.outDir = value
      }
      else if (flag === '--timeout') {
        if (args.command !== 'run')
          return { error: '--timeout is only valid with run' }
        const parsed = parseIntInRange(value, '--timeout', 30, 3600)
        if (typeof parsed !== 'number')
          return parsed
        args.timeoutSeconds = parsed
      }
      else {
        if (args.command !== 'run')
          return { error: '--boot-timeout is only valid with run' }
        const parsed = parseIntInRange(value, '--boot-timeout', 30, 600)
        if (typeof parsed !== 'number')
          return parsed
        args.bootTimeoutSeconds = parsed
      }
    }
    else if (flag.startsWith('--')) {
      return { error: `unknown flag "${flag}"` }
    }
    else {
      return { error: `unexpected argument "${flag}"` }
    }
  }

  if (args.command === 'run') {
    if (args.appPath && args.dmgPath)
      return { error: '--app and --dmg cannot be combined' }
    if (args.scenario && args.scriptPath)
      return { error: '--scenario and --script cannot be combined' }
    if (!args.scenario && !args.scriptPath)
      args.scenario = 'smoke'
  }
  if (args.command === 'down' && explicitName)
    args.nameFilter = args.name

  return args
}

export interface QaMacHostSpec {
  platform: NodeJS.Platform
  arch: string
  cpuCount: number
  totalMemoryBytes: number
}

export type QaMacPlatformVerdict = { ok: true } | { ok: false, message: string }

/** Tart runs Apple Silicon macOS guests via Virtualization.framework, so non-arm64 or non-darwin hosts are refused. */
export function checkQaMacPlatform(host: Pick<QaMacHostSpec, 'platform' | 'arch'>): QaMacPlatformVerdict {
  if (host.platform !== 'darwin')
    return { ok: false, message: 'qa:mac needs a macOS host. On Linux, use pnpm qa:display instead.' }
  if (host.arch !== 'arm64')
    return { ok: false, message: `qa:mac needs Apple Silicon (arm64); this host is ${host.arch}.` }
  return { ok: true }
}

export interface QaMacConfig {
  tartBin: string
  tartHome?: string
  baseVm: string
  cpu: number
  memoryMb: number
  display: string
  minFreeGiB: number
}

/** Auto-sizes vCPU and RAM to leave headroom for the host OS and agent harness on 16 GB laptops. */
export function defaultVmSizing(host: Pick<QaMacHostSpec, 'cpuCount' | 'totalMemoryBytes'>): { cpu: number, memoryMb: number } {
  const cpu = Math.max(2, Math.min(4, Math.floor(host.cpuCount / 2)))
  const totalGiB = host.totalMemoryBytes / (1024 ** 3)
  const memoryMb = totalGiB >= 24 ? 6144 : 4096
  return { cpu, memoryMb }
}

export function resolveQaMacConfig(
  env: Record<string, string | undefined>,
  args: Pick<QaMacArgs, 'base' | 'cpu' | 'memoryMb' | 'display'>,
  host: Pick<QaMacHostSpec, 'cpuCount' | 'totalMemoryBytes'>,
): QaMacConfig | { error: string } {
  const sizing = defaultVmSizing(host)

  const envBase = env.AIRI_QA_MAC_BASE?.trim()
  const baseVm = args.base ?? (envBase || defaultQaMacBase)
  if (!namePattern.test(baseVm) || isEphemeralVmName(baseVm))
    return { error: `invalid base VM name "${baseVm}"` }

  let cpu = args.cpu ?? sizing.cpu
  if (args.cpu === undefined && env.AIRI_QA_MAC_CPU?.trim()) {
    const parsed = parseIntInRange(env.AIRI_QA_MAC_CPU.trim(), 'AIRI_QA_MAC_CPU', 2, 8)
    if (typeof parsed !== 'number')
      return parsed
    cpu = parsed
  }

  let memoryMb = args.memoryMb ?? sizing.memoryMb
  if (args.memoryMb === undefined && env.AIRI_QA_MAC_MEMORY_MB?.trim()) {
    const parsed = parseIntInRange(env.AIRI_QA_MAC_MEMORY_MB.trim(), 'AIRI_QA_MAC_MEMORY_MB', 3072, 16384)
    if (typeof parsed !== 'number')
      return parsed
    memoryMb = parsed
  }

  const display = args.display ?? (env.AIRI_QA_MAC_DISPLAY?.trim() || defaultQaMacDisplay)
  if (!displayPattern.test(display))
    return { error: `invalid display "${display}"; expected WIDTHxHEIGHT` }

  let minFreeGiB = defaultQaMacMinFreeGiB
  if (env.AIRI_QA_MAC_MIN_FREE_GIB?.trim()) {
    const parsed = parseIntInRange(env.AIRI_QA_MAC_MIN_FREE_GIB.trim(), 'AIRI_QA_MAC_MIN_FREE_GIB', 5, 500)
    if (typeof parsed !== 'number')
      return parsed
    minFreeGiB = parsed
  }

  const tartBin = env.AIRI_QA_MAC_TART?.trim() || 'tart'
  const tartHome = env.AIRI_QA_MAC_HOME?.trim() || env.TART_HOME?.trim() || undefined

  return { tartBin, tartHome, baseVm, cpu, memoryMb, display, minFreeGiB }
}

/** Builds a collision-free ephemeral VM name that `planOrphanReap` and `down` can recognize safely. */
export function ephemeralVmName(name: string, pid: number, timestampMs: number): string {
  return `${qaMacEphemeralPrefix}${name}-${pid}-${timestampMs}`
}

export function isEphemeralVmName(vmName: string): boolean {
  return vmName.startsWith(qaMacEphemeralPrefix) && /^[a-z0-9][a-z0-9-]*-\d+-\d+$/.test(vmName.slice(qaMacEphemeralPrefix.length))
}

/** Whether an ephemeral VM matches an optional `--name` filter passed to `down`. */
export function matchesEphemeralFilter(vmName: string, nameFilter?: string): boolean {
  if (!isEphemeralVmName(vmName))
    return false
  if (!nameFilter)
    return true
  const suffix = vmName.slice(qaMacEphemeralPrefix.length)
  return suffix.startsWith(`${nameFilter}-`) && /^\d+-\d+$/.test(suffix.slice(nameFilter.length + 1))
}

export interface QaMacPaths {
  stateDir: string
  leasesDir: string
  stagingRoot: string
  lockFile: string
}

export function qaMacPaths(cacheBaseDir: string): QaMacPaths {
  const stateDir = join(cacheBaseDir, 'airi-qa-mac')
  return {
    stateDir,
    leasesDir: join(stateDir, 'leases'),
    stagingRoot: join(stateDir, 'staging'),
    lockFile: join(stateDir, 'run.lock.json'),
  }
}

export function leaseFilePath(paths: QaMacPaths, vmName: string): string {
  return join(paths.leasesDir, `${vmName}.json`)
}

export function stagingDirPath(paths: QaMacPaths, vmName: string): string {
  return join(paths.stagingRoot, vmName)
}

export interface TartVmEntry {
  source: string
  name: string
  diskGb?: number
  sizeGb?: number
  running: boolean
  state: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Parses `tart list --format json` output into normalized VM entries. */
export function parseTartList(stdout: string): TartVmEntry[] {
  const trimmed = stdout.trim()
  if (!trimmed)
    return []
  const raw: unknown = JSON.parse(trimmed)
  if (!Array.isArray(raw))
    throw new Error('tart list output must be a JSON array')
  return raw.map((entry) => {
    if (!isRecord(entry) || typeof entry.Source !== 'string' || typeof entry.Name !== 'string')
      throw new Error('tart list entry is missing Source or Name')
    const state = typeof entry.State === 'string'
      ? entry.State
      : entry.Running === true ? 'running' : 'stopped'
    const running = typeof entry.Running === 'boolean' ? entry.Running : state.toLowerCase() === 'running'
    return {
      source: entry.Source,
      name: entry.Name,
      diskGb: typeof entry.Disk === 'number' ? entry.Disk : undefined,
      sizeGb: typeof entry.Size === 'number' ? entry.Size : undefined,
      running,
      state,
    }
  })
}

export interface QaMacLease {
  vmName: string
  name: string
  ownerPid: number
  startedAtMs: number
  expiresAtMs: number
  stagingDir?: string
}

export function parseQaMacLease(text: string): QaMacLease | null {
  try {
    const raw: unknown = JSON.parse(text)
    if (!isRecord(raw))
      return null
    if (
      typeof raw.vmName !== 'string'
      || typeof raw.name !== 'string'
      || typeof raw.ownerPid !== 'number'
      || !Number.isInteger(raw.ownerPid)
      || raw.ownerPid < 1
      || typeof raw.startedAtMs !== 'number'
      || !Number.isFinite(raw.startedAtMs)
      || typeof raw.expiresAtMs !== 'number'
      || !Number.isFinite(raw.expiresAtMs)
    ) {
      return null
    }
    if (raw.stagingDir !== undefined && typeof raw.stagingDir !== 'string')
      return null
    return {
      vmName: raw.vmName,
      name: raw.name,
      ownerPid: raw.ownerPid,
      startedAtMs: raw.startedAtMs,
      expiresAtMs: raw.expiresAtMs,
      stagingDir: raw.stagingDir,
    }
  }
  catch {
    return null
  }
}

export interface OrphanReapPlan {
  /** Ephemeral VMs whose owner died, whose lease expired, or that lack a valid lease. */
  orphans: Array<{ vmName: string, running: boolean, reason: string, stagingDir?: string }>
  /** Lease files on disk whose VM no longer exists in `tart list`. */
  staleLeases: string[]
  /** Ephemeral VMs still owned by a live process within their lease window. */
  live: Array<{ vmName: string, ownerPid: number, expiresAtMs: number }>
}

/**
 * Decides which ephemeral VMs can be safely reaped without disturbing live runs or any non-ephemeral VM (such as
 * `airi-qa-base` or unrelated user VMs).
 */
export function planOrphanReap(
  vms: readonly TartVmEntry[],
  leases: ReadonlyMap<string, QaMacLease | null>,
  isPidAlive: (pid: number) => boolean,
  nowMs: number,
  nameFilter?: string,
): OrphanReapPlan {
  const localEphemeral = vms.filter(vm => vm.source === 'local' && matchesEphemeralFilter(vm.name, nameFilter))
  const presentNames = new Set(localEphemeral.map(vm => vm.name))

  const orphans: OrphanReapPlan['orphans'] = []
  const live: OrphanReapPlan['live'] = []

  for (const vm of localEphemeral) {
    const lease = leases.get(vm.name) ?? null
    if (!lease) {
      orphans.push({ vmName: vm.name, running: vm.running, reason: 'missing or malformed lease' })
      continue
    }
    if (!isPidAlive(lease.ownerPid)) {
      orphans.push({ vmName: vm.name, running: vm.running, reason: `owner pid ${lease.ownerPid} exited`, stagingDir: lease.stagingDir })
      continue
    }
    if (lease.expiresAtMs <= nowMs) {
      orphans.push({ vmName: vm.name, running: vm.running, reason: 'lease expired', stagingDir: lease.stagingDir })
      continue
    }
    live.push({ vmName: vm.name, ownerPid: lease.ownerPid, expiresAtMs: lease.expiresAtMs })
  }

  const staleLeases: string[] = []
  for (const vmName of leases.keys()) {
    if (!presentNames.has(vmName) && matchesEphemeralFilter(vmName, nameFilter))
      staleLeases.push(vmName)
  }

  return { orphans, staleLeases, live }
}

export interface TartRunOptions {
  vmName: string
  stageDir: string
  outDir: string
  windowed: boolean
  audio: boolean
  /** Enables Apple VZ state suspend/resume (`--suspendable`). Incompatible with `--audio`. */
  suspendable?: boolean
  /** Passing `true` leaves `--net-fd` to the blackhole launcher; `false` is used only when online setup runs. */
  offline: boolean
  ephemeralDisk: boolean
}

/** Suspended resume is used whenever a saved state exists and virtual audio is not requested. */
export function shouldUseSuspendable(options: { audio: boolean, hasSavedState: boolean }): boolean {
  return !options.audio && options.hasSavedState
}

/**
 * Builds the `tart run` arguments (excluding `--net-fd`, which the blackhole socketpair launcher appends when `offline`
 * is true). Headless, no-clipboard, and no-audio are on by default so runs never touch the host desktop or speakers.
 */
export function tartRunArgs(options: TartRunOptions): string[] {
  return [
    'run',
    ...(options.suspendable ? ['--suspendable'] : []),
    ...(options.windowed ? [] : ['--no-graphics']),
    '--no-clipboard',
    ...(options.audio ? [] : ['--no-audio']),
    ...(options.ephemeralDisk ? ['--root-disk-opts=caching=cached,sync=none'] : []),
    `--dir=in:${options.stageDir}:ro`,
    `--dir=out:${options.outDir}`,
    options.vmName,
  ]
}

export function tartSetArgs(vmName: string, config: Pick<QaMacConfig, 'cpu' | 'memoryMb' | 'display'>): string[] {
  return ['set', vmName, '--cpu', String(config.cpu), '--memory', String(config.memoryMb), '--display', config.display]
}

export function checkFreeSpace(freeBytes: number, minFreeGiB: number): { ok: true, freeGiB: number } | { ok: false, freeGiB: number, message: string } {
  const freeGiB = Math.round((freeBytes / (1024 ** 3)) * 10) / 10
  if (freeGiB < minFreeGiB)
    return { ok: false, freeGiB, message: `only ${freeGiB} GiB free on the Tart storage volume; at least ${minFreeGiB} GiB is required.` }
  return { ok: true, freeGiB }
}
