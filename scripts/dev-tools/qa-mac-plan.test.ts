import { describe, expect, it } from 'vitest'

import {
  checkFreeSpace,
  checkQaMacPlatform,
  defaultQaMacBase,
  defaultQaMacDisplay,
  defaultQaMacImage,
  defaultVmSizing,
  ephemeralVmName,
  isEphemeralVmName,
  matchesEphemeralFilter,
  parseQaMacArgs,
  parseQaMacLease,
  parseTartList,
  planOrphanReap,
  qaMacPaths,
  resolveQaMacConfig,
  shouldUseSuspendable,
  tartRunArgs,
  tartSetArgs,
} from './qa-mac-plan'

describe('qa mac arguments', () => {
  it('defaults run to smoke scenario, headless, no audio, and 600s timeout', () => {
    expect(parseQaMacArgs(['run'])).toEqual({
      command: 'run',
      name: 'qa',
      image: defaultQaMacImage,
      force: false,
      noSuspend: false,
      scenario: 'smoke',
      blackBox: false,
      windowed: false,
      audio: false,
      timeoutSeconds: 600,
      bootTimeoutSeconds: 120,
    })
  })

  it('parses run options for packaged apps, scripts, and overrides', () => {
    expect(parseQaMacArgs([
      'run',
      '--app',
      '/path/to/AIRI.app',
      '--scenario',
      'install-launch',
      '--black-box',
      '--name',
      'agent-1',
      '--base',
      'custom-base',
      '--out',
      '.temp/qa/custom',
      '--windowed',
      '--audio',
      '--timeout',
      '300',
      '--boot-timeout',
      '90',
    ])).toEqual({
      command: 'run',
      name: 'agent-1',
      base: 'custom-base',
      image: defaultQaMacImage,
      force: false,
      noSuspend: false,
      appPath: '/path/to/AIRI.app',
      scenario: 'install-launch',
      blackBox: true,
      outDir: '.temp/qa/custom',
      windowed: true,
      audio: true,
      timeoutSeconds: 300,
      bootTimeoutSeconds: 90,
    })
  })

  it('accepts --script without setting a default scenario', () => {
    const parsed = parseQaMacArgs(['run', '--dmg', '/path/to/AIRI.dmg', '--script', 'my-check.sh'])
    expect(parsed).toMatchObject({ command: 'run', dmgPath: '/path/to/AIRI.dmg', scriptPath: 'my-check.sh' })
    expect(parsed).not.toHaveProperty('scenario')
  })

  it('parses setup options and down name filter', () => {
    expect(parseQaMacArgs(['setup', '--base', 'airi-base', '--cpu', '4', '--memory', '6144', '--display', '1920x1080', '--no-suspend', '--force'])).toMatchObject({
      command: 'setup',
      base: 'airi-base',
      cpu: 4,
      memoryMb: 6144,
      display: '1920x1080',
      noSuspend: true,
      force: true,
    })
    expect(parseQaMacArgs(['down', '--name', 'lane-2'])).toMatchObject({ command: 'down', nameFilter: 'lane-2' })
    expect(parseQaMacArgs(['down'])).not.toHaveProperty('nameFilter')
  })

  it.each([
    [[], 'missing command'],
    [['start'], 'unknown command "start"'],
    [['run', '--app', 'a.app', '--dmg', 'a.dmg'], '--app and --dmg cannot be combined'],
    [['run', '--scenario', 'smoke', '--script', 'x.sh'], '--scenario and --script cannot be combined'],
    [['run', '--scenario', 'unknown'], '--scenario must be one of smoke, install-launch, diagnostics-cli'],
    [['setup', '--base', 'airi-qa-ephemeral-x-1-2'], '--base must not start with "airi-qa-ephemeral-"'],
    [['setup', '--cpu', '1'], '--cpu must be an integer from 2 to 8'],
    [['setup', '--memory', '1024'], '--memory must be an integer from 3072 to 16384'],
    [['setup', '--display', 'wide'], '--display must look like 1440x900 or 1920x1080'],
    [['run', '--timeout', '10'], '--timeout must be an integer from 30 to 3600'],
    [['run', '--name', '../bad'], '--name must match'],
    [['status', '--windowed'], '--windowed is only valid with run'],
    [['doctor', '--force'], '--force is only valid with setup'],
    [['run', '--no-suspend'], '--no-suspend is only valid with setup'],
    [['status', 'extra'], 'unexpected argument "extra"'],
  ])('rejects invalid input %j', (argv, fragment) => {
    const result = parseQaMacArgs(argv)
    expect('error' in result && result.error).toContain(fragment)
  })
})

describe('platform, sizing, and configuration', () => {
  it('accepts only Apple Silicon macOS hosts', () => {
    expect(checkQaMacPlatform({ platform: 'darwin', arch: 'arm64' })).toEqual({ ok: true })
    expect(checkQaMacPlatform({ platform: 'linux', arch: 'x64' })).toMatchObject({ ok: false })
    expect(checkQaMacPlatform({ platform: 'darwin', arch: 'x64' })).toMatchObject({ ok: false })
  })

  it('auto-sizes conservatively on 16 GB hosts and scales up on 24 GB+ hosts', () => {
    expect(defaultVmSizing({ cpuCount: 8, totalMemoryBytes: 16 * 1024 ** 3 })).toEqual({ cpu: 4, memoryMb: 4096 })
    expect(defaultVmSizing({ cpuCount: 12, totalMemoryBytes: 32 * 1024 ** 3 })).toEqual({ cpu: 4, memoryMb: 6144 })
    expect(defaultVmSizing({ cpuCount: 4, totalMemoryBytes: 16 * 1024 ** 3 })).toEqual({ cpu: 2, memoryMb: 4096 })
  })

  it('merges env overrides with CLI precedence', () => {
    const host = { cpuCount: 8, totalMemoryBytes: 16 * 1024 ** 3 }
    const env = {
      AIRI_QA_MAC_HOME: '/home/user/tart-home',
      AIRI_QA_MAC_TART: '/opt/tart/tart',
      AIRI_QA_MAC_BASE: 'my-base',
      AIRI_QA_MAC_CPU: '3',
      AIRI_QA_MAC_MEMORY_MB: '5120',
      AIRI_QA_MAC_DISPLAY: '1920x1080',
      AIRI_QA_MAC_MIN_FREE_GIB: '30',
    }
    expect(resolveQaMacConfig(env, {}, host)).toEqual({
      tartBin: '/opt/tart/tart',
      tartHome: '/home/user/tart-home',
      baseVm: 'my-base',
      cpu: 3,
      memoryMb: 5120,
      display: '1920x1080',
      minFreeGiB: 30,
    })
    expect(resolveQaMacConfig(env, { base: 'cli-base', cpu: 4, memoryMb: 4096, display: defaultQaMacDisplay }, host)).toMatchObject({
      baseVm: 'cli-base',
      cpu: 4,
      memoryMb: 4096,
      display: defaultQaMacDisplay,
    })
    expect(resolveQaMacConfig({}, {}, host)).toMatchObject({
      tartBin: 'tart',
      tartHome: undefined,
      baseVm: defaultQaMacBase,
      cpu: 4,
      memoryMb: 4096,
      minFreeGiB: 20,
    })
  })
})

describe('ephemeral naming, tart args, and orphan reaping', () => {
  it('distinguishes ephemeral VMs from base and unrelated VMs', () => {
    const vm = ephemeralVmName('smoke-1', 4200, 1700000000000)
    expect(vm).toBe('airi-qa-ephemeral-smoke-1-4200-1700000000000')
    expect(isEphemeralVmName(vm)).toBe(true)
    expect(isEphemeralVmName('airi-qa-base')).toBe(false)
    expect(isEphemeralVmName('vm-disposable-1')).toBe(false)
    expect(matchesEphemeralFilter(vm, 'smoke-1')).toBe(true)
    expect(matchesEphemeralFilter(vm, 'smoke')).toBe(false)
    expect(matchesEphemeralFilter(vm)).toBe(true)
  })

  it('builds isolated headless tart run arguments by default', () => {
    expect(tartRunArgs({
      vmName: 'airi-qa-ephemeral-qa-1-2',
      stageDir: '/tmp/stage',
      outDir: '/tmp/out',
      windowed: false,
      audio: false,
      suspendable: true,
      offline: true,
      ephemeralDisk: true,
    })).toEqual([
      'run',
      '--suspendable',
      '--no-graphics',
      '--no-clipboard',
      '--no-audio',
      '--root-disk-opts=caching=cached,sync=none',
      '--dir=in:/tmp/stage:ro',
      '--dir=out:/tmp/out',
      'airi-qa-ephemeral-qa-1-2',
    ])

    expect(shouldUseSuspendable({ audio: false, hasSavedState: true })).toBe(true)
    expect(shouldUseSuspendable({ audio: true, hasSavedState: true })).toBe(false)
    expect(shouldUseSuspendable({ audio: false, hasSavedState: false })).toBe(false)

    expect(tartRunArgs({
      vmName: 'airi-qa-base',
      stageDir: '/tmp/stage',
      outDir: '/tmp/out',
      windowed: true,
      audio: true,
      offline: false,
      ephemeralDisk: false,
    })).toEqual([
      'run',
      '--no-clipboard',
      '--dir=in:/tmp/stage:ro',
      '--dir=out:/tmp/out',
      'airi-qa-base',
    ])

    expect(tartSetArgs('airi-qa-base', { cpu: 4, memoryMb: 4096, display: '1440x900' })).toEqual([
      'set',
      'airi-qa-base',
      '--cpu',
      '4',
      '--memory',
      '4096',
      '--display',
      '1440x900',
    ])
  })

  it('parses tart list json and reaps only dead, expired, or unleased ephemeral VMs', () => {
    const vms = parseTartList(JSON.stringify([
      { Source: 'local', Name: 'airi-qa-base', Disk: 50, Size: 40, State: 'stopped' },
      { Source: 'local', Name: 'unrelated-vm', Disk: 50, Size: 30, State: 'running' },
      { Source: 'OCI', Name: defaultQaMacImage, Disk: 50, Size: 40, State: 'stopped' },
      { Source: 'local', Name: 'airi-qa-ephemeral-qa-100-1000', State: 'running' },
      { Source: 'local', Name: 'airi-qa-ephemeral-qa-200-2000', State: 'stopped' },
      { Source: 'local', Name: 'airi-qa-ephemeral-qa-300-3000', State: 'running' },
      { Source: 'local', Name: 'airi-qa-ephemeral-qa-400-4000', State: 'stopped' },
    ]))

    const now = 500_000
    const leases = new Map([
      ['airi-qa-ephemeral-qa-100-1000', parseQaMacLease(JSON.stringify({ vmName: 'airi-qa-ephemeral-qa-100-1000', name: 'qa', ownerPid: 100, startedAtMs: 1000, expiresAtMs: now + 60_000 }))],
      ['airi-qa-ephemeral-qa-200-2000', parseQaMacLease(JSON.stringify({ vmName: 'airi-qa-ephemeral-qa-200-2000', name: 'qa', ownerPid: 200, startedAtMs: 2000, expiresAtMs: now + 60_000, stagingDir: '/cache/staging/200' }))],
      ['airi-qa-ephemeral-qa-300-3000', parseQaMacLease(JSON.stringify({ vmName: 'airi-qa-ephemeral-qa-300-3000', name: 'qa', ownerPid: 300, startedAtMs: 3000, expiresAtMs: now - 1 }))],
      ['airi-qa-ephemeral-qa-999-9000', parseQaMacLease(JSON.stringify({ vmName: 'airi-qa-ephemeral-qa-999-9000', name: 'qa', ownerPid: 999, startedAtMs: 9000, expiresAtMs: now + 60_000 }))],
    ])

    const plan = planOrphanReap(vms, leases, pid => pid === 100 || pid === 300, now)
    expect(plan.live).toEqual([{ vmName: 'airi-qa-ephemeral-qa-100-1000', ownerPid: 100, expiresAtMs: now + 60_000 }])
    expect(plan.orphans).toEqual([
      { vmName: 'airi-qa-ephemeral-qa-200-2000', running: false, reason: 'owner pid 200 exited', stagingDir: '/cache/staging/200' },
      { vmName: 'airi-qa-ephemeral-qa-300-3000', running: true, reason: 'lease expired', stagingDir: undefined },
      { vmName: 'airi-qa-ephemeral-qa-400-4000', running: false, reason: 'missing or malformed lease' },
    ])
    expect(plan.staleLeases).toEqual(['airi-qa-ephemeral-qa-999-9000'])
  })

  it('computes cache paths and enforces the free-space floor', () => {
    expect(qaMacPaths('/home/user/Library/Caches')).toEqual({
      stateDir: '/home/user/Library/Caches/airi-qa-mac',
      leasesDir: '/home/user/Library/Caches/airi-qa-mac/leases',
      stagingRoot: '/home/user/Library/Caches/airi-qa-mac/staging',
      lockFile: '/home/user/Library/Caches/airi-qa-mac/run.lock.json',
    })
    expect(checkFreeSpace(25 * 1024 ** 3, 20)).toEqual({ ok: true, freeGiB: 25 })
    expect(checkFreeSpace(15 * 1024 ** 3, 20)).toMatchObject({ ok: false, freeGiB: 15 })
  })
})
