#!/usr/bin/env node
/**
 * Guest-side scenario runner staged into the read-only VirtioFS `in` share and invoked via `tart exec`.
 * Uses only Node.js built-ins (no workspace node_modules needed inside the guest).
 *
 * Arguments:
 *   node guest-runner.mjs --mode <smoke|install-launch|diagnostics-cli|script> [--black-box] [--settle-ms 5000]
 */
import process from 'node:process'

import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

/** Main-process log patterns that indicate a fatal startup or runtime error. */
const mainFatalPattern = /App threw an error during load|UnhandledPromiseRejection|Uncaught Exception|FATAL:/i

function parseArgs(argv) {
  const opts = { mode: 'smoke', blackBox: false, settleMs: 5000 }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--mode')
      opts.mode = argv[++i] ?? 'smoke'
    else if (arg === '--black-box')
      opts.blackBox = true
    else if (arg === '--settle-ms')
      opts.settleMs = Number(argv[++i] ?? '5000')
  }
  return opts
}

function capture(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', timeout: 60_000, ...opts }).trim()
}

function readTail(filePath, maxBytes = 8192) {
  if (!existsSync(filePath))
    return null
  try {
    const text = readFileSync(filePath, 'utf8')
    return text.length > maxBytes ? text.slice(-maxBytes) : text
  }
  catch {
    return null
  }
}

/** Finds the Apple VirtioFS automount point dynamically from `mount` output. */
async function waitForVirtioFsMount(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const out = capture('mount', [])
    for (const line of out.split('\n')) {
      const match = /^.+ on (.+) \((?:AppleVirtIOFS|virtiofs)[,)]/i.exec(line)
      if (match && existsSync(join(match[1], 'in')) && existsSync(join(match[1], 'out')))
        return match[1]
    }
    await sleep(500)
  }
  throw new Error('Timed out waiting for VirtioFS automount (in/out shares)')
}

function pythonBin() {
  for (const candidate of ['/opt/homebrew/bin/python3', '/usr/bin/python3']) {
    if (existsSync(candidate))
      return candidate
  }
  return 'python3'
}

function checkPreflight(inDir, outDir) {
  const session = capture('launchctl', ['managername'])
  if (session !== 'Aqua')
    throw new Error(`Expected Aqua GUI session, got "${session}"`)

  // Verify no IPv4 default route exists (offline air-gap invariant).
  const ipv4Routes = capture('netstat', ['-rn', '-f', 'inet'])
  const defaultRoute = ipv4Routes.split('\n').find(line => /^default\s/.test(line))
  if (defaultRoute)
    throw new Error(`Guest has an IPv4 default route (expected offline): ${defaultRoute}`)

  // Verify read-only input share and writable output share.
  const roProbe = spawnSync('touch', [join(inDir, '.ro-check')], { encoding: 'utf8' })
  if (roProbe.status === 0)
    throw new Error('Input VirtioFS share is unexpectedly writable')
  const probeFile = join(outDir, '.guest-write-probe')
  writeFileSync(probeFile, 'ok\n')
  rmSync(probeFile, { force: true })

  const macosVersion = capture('sw_vers', ['-productVersion'])
  const macosBuild = capture('sw_vers', ['-buildVersion'])
  // Close any login-launched Terminal window before app launch so desktop screenshots stay clean.
  spawnSync('pkill', ['-x', 'Terminal'], { stdio: 'ignore' })
  return { session, macosVersion, macosBuild, offlineIpv4: true, virtiofsRo: true }
}

function installArtifact(inDir) {
  const targetApp = '/Applications/AIRI.app'
  rmSync(targetApp, { recursive: true, force: true })

  const stagedApp = join(inDir, 'AIRI.app')
  const stagedDmg = join(inDir, 'AIRI.dmg')

  if (existsSync(stagedApp)) {
    // `-X` skips extended attributes on framework symlinks, which AppleVirtIOFS rejects with ELOOP.
    execFileSync('cp', ['-RX', stagedApp, targetApp], { timeout: 120_000 })
    return { source: 'app', installedPath: targetApp }
  }
  if (existsSync(stagedDmg)) {
    const mountDir = '/tmp/airi-qa-dmg-mount'
    rmSync(mountDir, { recursive: true, force: true })
    mkdirSync(mountDir, { recursive: true })
    execFileSync('hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mountDir, stagedDmg], { timeout: 120_000 })
    try {
      const appEntry = readdirSync(mountDir).find(name => name.toLowerCase().endsWith('.app'))
      if (!appEntry)
        throw new Error('No .app bundle found inside AIRI.dmg')
      execFileSync('cp', ['-RX', join(mountDir, appEntry), targetApp], { timeout: 120_000 })
    }
    finally {
      spawnSync('hdiutil', ['detach', mountDir, '-quiet'], { timeout: 30_000 })
    }
    return { source: 'dmg', installedPath: targetApp }
  }
  throw new Error('Neither AIRI.app nor AIRI.dmg was staged in the input share')
}

function checkCodeSignAndDiagnostics(installedPath) {
  const codesign = spawnSync('codesign', ['--verify', '--verbose=1', installedPath], { encoding: 'utf8', timeout: 60_000 })
  const diagBin = join(installedPath, 'Contents/Resources/airi-diagnostics')
  const versionRes = spawnSync(diagBin, ['version', '--json'], { encoding: 'utf8', timeout: 30_000 })
  let versionJson = null
  try {
    versionJson = JSON.parse(versionRes.stdout.trim())
  }
  catch {}
  return {
    codesignOk: codesign.status === 0,
    codesignDetail: `${codesign.stdout}${codesign.stderr}`.trim(),
    diagnosticsExit: versionRes.status ?? 1,
    diagnosticsVersion: versionJson,
    diagnosticsStderr: versionRes.stderr.trim(),
  }
}

function findAiriMainPid() {
  const res = spawnSync('pgrep', ['-f', '/Applications/AIRI\\.app/Contents/MacOS/'], { encoding: 'utf8' })
  if (res.status !== 0)
    return null
  const first = res.stdout.trim().split('\n')[0]
  return first && /^\d+$/.test(first) ? Number(first) : null
}

function axInspect(inDir, pid) {
  const res = spawnSync(pythonBin(), ['-I', join(inDir, 'ax-macos.py'), 'inspect', String(pid)], { encoding: 'utf8', timeout: 15_000 })
  if (res.status !== 0)
    return { ok: false, error: res.stderr.trim() || `exit ${res.status}` }
  try {
    return { ok: true, ...JSON.parse(res.stdout.trim()) }
  }
  catch (error) {
    return { ok: false, error: String(error) }
  }
}

function axCloseWindow(inDir, pid, title) {
  const res = spawnSync(pythonBin(), ['-I', join(inDir, 'ax-macos.py'), 'close-window', String(pid), title], { encoding: 'utf8', timeout: 15_000 })
  if (res.status !== 0)
    return { closed: false, error: res.stderr.trim() }
  try {
    return JSON.parse(res.stdout.trim())
  }
  catch {
    return { closed: false }
  }
}

function screencapture(outFile) {
  const res = spawnSync('screencapture', ['-x', outFile], { encoding: 'utf8', timeout: 20_000 })
  return { ok: res.status === 0 && existsSync(outFile), stderr: res.stderr.trim() }
}

/** Captures a last-gasp screenshot, process list, and app.log tail so headless failures are diagnosable blindly. */
function captureFailureDiagnostics(outDir) {
  const shotPath = join(outDir, 'failure.png')
  const shot = screencapture(shotPath)
  const psRes = spawnSync('ps', ['-eo', 'pid,ppid,pcpu,rss,comm'], { encoding: 'utf8', timeout: 10_000 })
  if (psRes.stdout)
    writeFileSync(join(outDir, 'failure-ps.txt'), psRes.stdout)
  return {
    failureScreenshot: shot.ok ? 'failure.png' : null,
    appLogTail: readTail(join(outDir, 'app.log'), 4096),
    psFile: psRes.stdout ? 'failure-ps.txt' : null,
  }
}

async function waitForExit(pid, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0)
    }
    catch {
      return true
    }
    await sleep(250)
  }
  return false
}

async function stopAiri(pid, browserWsUrl = null) {
  if (browserWsUrl) {
    try {
      const browser = await SimpleCdp.connect(browserWsUrl, 5_000)
      try {
        await browser.send('Browser.close', {}, 5_000)
      }
      catch {}
      finally {
        browser.close()
      }
    }
    catch {}
    if (pid && await waitForExit(pid, 8_000))
      return true
  }
  if (!pid)
    return true
  try {
    process.kill(pid, 'SIGTERM')
  }
  catch {
    return true
  }
  if (await waitForExit(pid, 10_000))
    return true
  try {
    process.kill(pid, 'SIGKILL')
  }
  catch {}
  return waitForExit(pid, 5_000)
}

class SimpleCdp {
  constructor(ws) {
    this.ws = ws
    this.nextId = 1
    this.pending = new Map()
    this.events = []
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data))
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id)
        if (entry) {
          this.pending.delete(msg.id)
          if (msg.error)
            entry.reject(new Error(JSON.stringify(msg.error)))
          else
            entry.resolve(msg.result)
        }
      }
      else if (msg.method) {
        this.events.push(msg)
      }
    })
  }

  static connect(wsUrl, timeoutMs = 15_000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl)
      const timer = setTimeout(() => {
        ws.close()
        reject(new Error(`CDP connect timeout: ${wsUrl}`))
      }, timeoutMs)
      ws.addEventListener('open', () => {
        clearTimeout(timer)
        resolve(new SimpleCdp(ws))
      })
      ws.addEventListener('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
    })
  }

  send(method, params = {}, timeoutMs = 15_000) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP timeout for ${method}`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: (val) => {
          clearTimeout(timer)
          resolve(val)
        },
        reject: (err) => {
          clearTimeout(timer)
          reject(err)
        },
      })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async evalValue(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (res?.exceptionDetails)
      throw new Error(res.exceptionDetails.text ?? 'CDP evaluation threw')
    return res?.result?.value
  }

  close() {
    try {
      this.ws.close()
    }
    catch {}
  }
}

async function waitForCdpTargets(port, logPath, timeoutMs = 45_000) {
  const startedAt = Date.now()
  const deadline = startedAt + timeoutMs
  let sawProcess = false
  while (Date.now() < deadline) {
    const pid = findAiriMainPid()
    if (pid)
      sawProcess = true
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json`)
      if (res.ok) {
        const targets = await res.json()
        const stage = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl && /synced-leader=true/.test(t.url))
        if (stage) {
          let browserWsUrl = null
          try {
            const ver = await fetch(`http://127.0.0.1:${port}/json/version`)
            if (ver.ok)
              browserWsUrl = (await ver.json()).webSocketDebuggerUrl ?? null
          }
          catch {}
          return { targets, stage, browserWsUrl }
        }
      }
    }
    catch {}

    // Fail fast when AIRI exited before opening CDP instead of waiting out the full timeout.
    const elapsed = Date.now() - startedAt
    if (!pid && (sawProcess || elapsed > 3_000)) {
      const tail = readTail(logPath, 1024)
      throw new Error(`AIRI exited before opening CDP on port ${port}${tail ? `\napp.log tail:\n${tail.trim()}` : ''}`)
    }
    await sleep(400)
  }
  throw new Error(`Timed out waiting for CDP stage target on port ${port}`)
}

async function pollAxReady(inDir, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  let lastAx = null
  let pid = null
  while (Date.now() < deadline) {
    pid = findAiriMainPid()
    if (pid) {
      lastAx = axInspect(inDir, pid)
      if (lastAx.ok && lastAx.windows?.some(w => w.title === 'AIRI') && lastAx.trayItems?.length > 0)
        return { pid, ax: lastAx }
    }
    await sleep(400)
  }
  return { pid, ax: lastAx }
}

async function runBlackBoxLaunch(inDir, outDir, settleMs) {
  const failures = []
  execFileSync('open', ['-n', '/Applications/AIRI.app'], { timeout: 20_000 })

  const { pid, ax } = await pollAxReady(inDir, 30_000)

  if (!pid)
    failures.push('AIRI main process did not start via LaunchServices')
  if (!ax?.ok)
    failures.push(`AX inspection failed: ${ax?.error ?? 'no response'}`)
  if (ax?.ok && !ax.windows?.some(w => w.title === 'AIRI'))
    failures.push('Main AIRI window did not appear')
  if (ax?.ok && !(ax.trayItems?.length > 0))
    failures.push('Menu bar tray item did not appear')

  await sleep(Math.min(settleMs, 5000))
  const shot1 = screencapture(join(outDir, '01-blackbox-launch.png'))
  if (!shot1.ok)
    failures.push(`screencapture failed: ${shot1.stderr}`)

  let dismissedOnboarding = null
  if (pid && ax?.windows?.some(w => w.title === 'Welcome to AIRI')) {
    dismissedOnboarding = axCloseWindow(inDir, pid, 'Welcome to AIRI')
    await sleep(1000)
    screencapture(join(outDir, '02-after-onboarding-close.png'))
  }

  const exitedCleanly = await stopAiri(pid)
  if (!exitedCleanly)
    failures.push('AIRI process did not exit cleanly')

  return {
    mode: 'black-box',
    pid,
    ax,
    dismissedOnboarding,
    screenshots: ['01-blackbox-launch.png', ...(dismissedOnboarding?.closed ? ['02-after-onboarding-close.png'] : [])],
    exitedCleanly,
    failures,
  }
}

async function runHybridSmoke(inDir, outDir, settleMs) {
  const failures = []
  const port = 9222
  const profileDir = '/tmp/airi-qa-smoke-profile'
  rmSync(profileDir, { recursive: true, force: true })
  mkdirSync(profileDir, { recursive: true })

  const logPath = join(outDir, 'app.log')
  // Launch through LaunchServices (`open -n`) so macOS registers the bundle's NSStatusItem tray icon
  // identically to a real user launch while still passing CDP and isolated profile variables.
  execFileSync('open', [
    '-n',
    '/Applications/AIRI.app',
    '--env',
    `APP_USER_DATA_PATH=${profileDir}`,
    '--env',
    'APP_REMOTE_DEBUG=true',
    '--env',
    `APP_REMOTE_DEBUG_PORT=${port}`,
    '--env',
    'APP_REMOTE_DEBUG_NO_OPEN=true',
    '--env',
    'AIRI_PERF_RECORD=0',
    '--stdout',
    logPath,
    '--stderr',
    logPath,
  ], { timeout: 20_000 })

  const clients = []
  const rendererErrors = []
  let webgl = null
  let mainPageInfo = null
  let ax = null
  let targetsSummary = []
  let browserWsUrl = null

  try {
    const { targets, stage, browserWsUrl: wsUrl } = await waitForCdpTargets(port, logPath, 45_000)
    browserWsUrl = wsUrl
    targetsSummary = targets.map(t => ({ type: t.type, title: t.title, url: t.url }))

    for (const target of targets) {
      if (target.type !== 'page' || !target.webSocketDebuggerUrl)
        continue
      const client = await SimpleCdp.connect(target.webSocketDebuggerUrl)
      await client.send('Runtime.enable')
      await client.send('Log.enable')
      clients.push({ target, client })
    }

    await sleep(settleMs)

    const stageClient = clients.find(entry => entry.target.id === stage.id)?.client
    if (!stageClient) {
      failures.push('Could not attach CDP client to main stage target')
    }
    else {
      mainPageInfo = await stageClient.evalValue(`({
        title: document.title,
        href: location.href,
        readyState: document.readyState,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        devicePixelRatio: window.devicePixelRatio,
        canvasCount: document.querySelectorAll('canvas').length,
      })`)
      webgl = await stageClient.evalValue(`(() => {
        const c = document.createElement('canvas')
        const gl = c.getContext('webgl2') || c.getContext('webgl')
        if (!gl) return { supported: false }
        const dbg = gl.getExtension('WEBGL_debug_renderer_info')
        return {
          supported: true,
          version: gl.getParameter(gl.VERSION),
          vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
          renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
          webgpu: Boolean(navigator.gpu),
        }
      })()`)
    }

    if (!webgl?.supported)
      failures.push('WebGL context could not be initialized in packaged AIRI')
    else if (/swiftshader/i.test(String(webgl.renderer ?? '')))
      failures.push(`WebGL fell back to software renderer: ${webgl.renderer}`)

    for (const { target, client } of clients) {
      for (const ev of client.events) {
        if (ev.method === 'Runtime.exceptionThrown') {
          rendererErrors.push({ target: target.url, kind: 'exception', detail: ev.params?.exceptionDetails?.text ?? 'exception' })
        }
        else if (ev.method === 'Runtime.consoleAPICalled' && ev.params?.type === 'error') {
          const text = (ev.params.args ?? []).map(a => a.value ?? a.description ?? '').join(' ')
          rendererErrors.push({ target: target.url, kind: 'console.error', detail: text })
        }
        else if (ev.method === 'Log.entryAdded' && ev.params?.entry?.level === 'error') {
          rendererErrors.push({ target: target.url, kind: 'log.error', detail: ev.params.entry.text ?? '' })
        }
      }
    }
    if (rendererErrors.length > 0)
      failures.push(`Observed ${rendererErrors.length} renderer error(s)`)

    const logContent = readTail(logPath, 65_536)
    if (logContent && mainFatalPattern.test(logContent))
      failures.push(`Main-process log matched fatal pattern: ${mainFatalPattern.exec(logContent)?.[0]}`)

    const polled = await pollAxReady(inDir, 15_000)
    ax = polled.ax
    if (!ax?.ok || !ax.windows?.some(w => w.title === 'AIRI'))
      failures.push('Main AIRI window not found via Accessibility')
    if (!ax?.ok || !(ax.trayItems?.length > 0))
      failures.push('AIRI menu bar tray item not found via Accessibility')

    const shot = screencapture(join(outDir, '01-smoke-desktop.png'))
    if (!shot.ok)
      failures.push(`screencapture failed: ${shot.stderr}`)
  }
  finally {
    for (const { client } of clients)
      client.close()
    const pid = findAiriMainPid()
    const exitedCleanly = await stopAiri(pid, browserWsUrl)
    if (!exitedCleanly)
      failures.push('AIRI did not exit cleanly after smoke run')
  }

  return {
    mode: 'hybrid-cdp',
    targets: targetsSummary,
    mainPageInfo,
    webgl,
    rendererErrors,
    ax,
    screenshots: ['01-smoke-desktop.png'],
    failures,
  }
}

async function runCustomScript(inDir, outDir, blackBox) {
  const scriptPath = join(inDir, 'custom-script')
  if (!existsSync(scriptPath))
    throw new Error('Custom script was not staged in input share')
  const res = spawnSync(scriptPath, [], {
    env: {
      ...process.env,
      AIRI_QA_MAC_IN: inDir,
      AIRI_QA_MAC_OUT: outDir,
      AIRI_QA_MAC_APP: '/Applications/AIRI.app',
      AIRI_QA_MAC_BLACK_BOX: blackBox ? '1' : '0',
    },
    encoding: 'utf8',
    timeout: 480_000,
  })
  writeFileSync(join(outDir, 'script.stdout.log'), res.stdout ?? '')
  writeFileSync(join(outDir, 'script.stderr.log'), res.stderr ?? '')
  return {
    mode: 'script',
    exitCode: res.status ?? 1,
    failures: res.status === 0 ? [] : [`custom script exited with code ${res.status ?? res.signal}`],
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  const mountRoot = await waitForVirtioFsMount()
  const inDir = join(mountRoot, 'in')
  const outDir = join(mountRoot, 'out')

  const report = {
    mode: opts.mode,
    blackBox: opts.blackBox,
    pass: false,
    preflight: null,
    install: null,
    packaging: null,
    scenario: null,
    diagnostics: null,
    failures: [],
  }

  try {
    report.preflight = checkPreflight(inDir, outDir)
    report.install = installArtifact(inDir)
    report.packaging = checkCodeSignAndDiagnostics(report.install.installedPath)
    if (!report.packaging.codesignOk)
      report.failures.push(`codesign verification failed: ${report.packaging.codesignDetail}`)
    if (report.packaging.diagnosticsExit !== 0 || !report.packaging.diagnosticsVersion?.selection?.fromInstaller)
      report.failures.push(`airi-diagnostics version check failed (exit ${report.packaging.diagnosticsExit})`)

    if (opts.mode === 'diagnostics-cli') {
      const diagBin = join(report.install.installedPath, 'Contents/Resources/airi-diagnostics')
      const profileDir = '/tmp/airi-qa-diag-empty'
      mkdirSync(profileDir, { recursive: true })
      const summary = spawnSync(diagBin, ['summary', '--profile', profileDir, '--json'], { encoding: 'utf8', timeout: 20_000 })
      report.scenario = {
        mode: 'diagnostics-cli',
        emptyProfileSummaryExit: summary.status ?? 1,
        emptyProfileSummaryStdout: summary.stdout.trim(),
        emptyProfileSummaryStderr: summary.stderr.trim(),
        failures: [],
      }
    }
    else if (opts.mode === 'install-launch' || (opts.mode === 'smoke' && opts.blackBox)) {
      report.scenario = await runBlackBoxLaunch(inDir, outDir, opts.settleMs)
    }
    else if (opts.mode === 'smoke') {
      report.scenario = await runHybridSmoke(inDir, outDir, opts.settleMs)
    }
    else if (opts.mode === 'script') {
      report.scenario = await runCustomScript(inDir, outDir, opts.blackBox)
    }
    else {
      throw new Error(`Unknown guest runner mode "${opts.mode}"`)
    }

    if (report.scenario?.failures?.length)
      report.failures.push(...report.scenario.failures)

    report.pass = report.failures.length === 0
  }
  catch (error) {
    const detail = typeof error === 'object' && error !== null && 'message' in error ? String(error.message) : String(error)
    report.failures.push(detail)
    report.pass = false
  }

  if (!report.pass)
    report.diagnostics = captureFailureDiagnostics(outDir)

  writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
  console.info(JSON.stringify({ pass: report.pass, mode: report.mode, failures: report.failures }, null, 2))
  process.exit(report.pass ? 0 : 1)
}

await main()
