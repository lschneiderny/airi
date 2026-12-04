import type { DoctorProbes, DoctorRow, WarmRunResult } from './doctor'

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createSystemProbes, runDoctor, runWarm } from './doctor'

const cubismPaths = [
  'apps/stage-tamagotchi/public/assets/js/CubismSdkForWeb-5-r.3/Core/live2dcubismcore.min.js',
]

function healthyProbes(overrides: Partial<DoctorProbes> = {}): DoctorProbes {
  return {
    platform: () => 'win32',
    sessionType: () => undefined,
    nodeVersion: () => 'v26.7.3',
    readToolVersions: () => 'nodejs 26.7.0\npnpm   11.24.0\n',
    resolvePnpm: () => ({ version: '11.24.0', entry: '/pnpm/bin/pnpm.mjs' }),
    exists: () => true,
    packageManifests: () => [
      { dir: 'packages/i18n', exports: { '.': { types: './dist/index.d.mts', default: './dist/index.mjs' } } },
      { dir: 'packages/source-only', exports: { '.': './src/index.ts' } },
    ],
    newestMtime: dir => dir === 'packages/i18n/dist' ? 2000 : 1000,
    chromiumExecutable: () => '/ms-playwright/chromium/chrome',
    existsAbsolute: () => true,
    env: { AIRI_QA_RIG_FORBOOTH: '/rigs/forbooth', AIRI_QA_MMD_MODEL: '/models/chisa/chisa.pmx', AIRI_QA_STORE: '/store' },
    listRig: () => ({ isDirectory: true, models: ['model/rig.model3.json'] }),
    listProcesses: async () => [{ pid: 7, commandLine: 'node vitest run' }],
    kwinPointer: async () => {
      throw new Error('kwinPointer must not run outside a Linux QA display')
    },
    macPointer: async () => {
      throw new Error('macPointer must not run outside macOS')
    },
    repoRoot: 'C:/repo',
    tempDir: () => '/tmp',
    diskUsage: () => ({ inodes: { used: 200, total: 1000 }, space: { used: 30, total: 100 } }),
    largestEntry: () => ({ path: '/tmp/.pnpm-store', entries: 106_419 }),
    qaOutput: () => ({ kind: 'link', target: '/store/win32/repo' }),
    probeWritable: () => null,
    renderTools: async () => ({ blender: { version: '5.3.0', mmdTools: true }, ffmpeg: { h264: 'libopenh264' } }),
    ...overrides,
  }
}

async function rowOf(id: string, probes: DoctorProbes): Promise<DoctorRow> {
  const row = (await runDoctor(probes)).find(candidate => candidate.id === id)
  if (!row)
    throw new Error(`no ${id} row`)
  return row
}

describe('runDoctor', () => {
  it('reports every check in order and all ok for a healthy checkout', async () => {
    const rows = await runDoctor(healthyProbes())

    expect(rows.map(row => row.id)).toEqual(['node-version', 'pnpm', 'temp-space', 'install', 'built-packages', 'cubism-core', 'playwright', 'rigs', 'review-render', 'qa-store', 'pointer-platform', 'stray-electron'])
    expect(rows.map(row => row.status)).toEqual(Array.from({ length: 12 }).fill('ok'))
  })

  it('temp-space warns above 80 % and fails above 95 % of inodes or space, on the temporary and the cache filesystem', async () => {
    const reading = (inodes: number | null, space: number) => ({ inodes: inodes === null ? null : { used: inodes, total: 100 }, space: { used: space, total: 100 } })
    const status = async (temp: ReturnType<typeof reading>, cache = reading(10, 10)) =>
      (await rowOf('temp-space', healthyProbes({ repoRoot: '/repo', diskUsage: path => path === '/tmp' ? temp : cache }))).status

    expect(await status(reading(80, 10))).toBe('ok')
    expect(await status(reading(81, 10))).toBe('warn')
    expect(await status(reading(96, 10))).toBe('fail')
    expect(await status(reading(10, 96))).toBe('fail')
    // btrfs and Windows report no inode table; only space counts there.
    expect(await status(reading(null, 50))).toBe('ok')
    expect(await status(reading(10, 10), reading(null, 90))).toBe('warn')
  })

  it('temp-space names the fullest directory and the fix when it is over the limit', async () => {
    const row = await rowOf('temp-space', healthyProbes({
      repoRoot: '/repo',
      diskUsage: () => ({ inodes: { used: 1_048_576, total: 1_048_576 }, space: { used: 75, total: 100 } }),
      largestEntry: () => ({ path: '/tmp/node-compile-cache', entries: 682_234 }),
    }))

    expect(row.status).toBe('fail')
    expect(row.detail).toContain('/tmp/node-compile-cache (682234)')
    expect(row.fix).toContain('/tmp/node-compile-cache')
  })

  it('temp-space warns when NODE_COMPILE_CACHE points into the temporary directory and measures the checkout cache otherwise', async () => {
    const measured: string[] = []
    const diskUsage = (path: string) => {
      measured.push(path)
      return { inodes: { used: 1, total: 100 }, space: { used: 1, total: 100 } }
    }
    const inherited = await rowOf('temp-space', healthyProbes({ repoRoot: '/repo', diskUsage, env: { NODE_COMPILE_CACHE: '/tmp/node-compile-cache' } }))

    expect(inherited.status).toBe('warn')
    expect(inherited.fix).toContain(join('/repo', 'node_modules', '.cache', 'node-compile-cache'))
    expect(measured).toEqual(['/tmp'])

    measured.length = 0
    const unset = await rowOf('temp-space', healthyProbes({ repoRoot: '/repo', diskUsage, env: {} }))

    expect(unset.status).toBe('ok')
    expect(measured).toEqual(['/tmp', join('/repo', 'node_modules', '.cache', 'node-compile-cache')])
  })

  it('node-version fails on a major.minor mismatch or a missing pin', async () => {
    expect((await rowOf('node-version', healthyProbes({ nodeVersion: () => 'v26.6.0' }))).status).toBe('fail')
    expect((await rowOf('node-version', healthyProbes({ readToolVersions: () => undefined }))).status).toBe('fail')
    expect((await rowOf('node-version', healthyProbes({ readToolVersions: () => 'pnpm 11.24.0\n' }))).status).toBe('fail')
  })

  it('pnpm fails with the resolver message when resolution throws', async () => {
    const row = await rowOf('pnpm', healthyProbes({ resolvePnpm: () => {
      throw new Error('Expected entry: /missing/pnpm.mjs')
    } }))

    expect(row).toMatchObject({ status: 'fail', detail: 'Expected entry: /missing/pnpm.mjs' })
  })

  it('install fails with the frozen-lockfile fix when .modules.yaml is missing', async () => {
    const row = await rowOf('install', healthyProbes({ exists: path => path !== 'node_modules/.modules.yaml' }))

    expect(row).toMatchObject({ status: 'fail', fix: 'pnpm install --frozen-lockfile' })
  })

  it('built-packages fails on a missing dist export and names the file', async () => {
    const row = await rowOf('built-packages', healthyProbes({ exists: path => path !== 'packages/i18n/dist/index.mjs' }))

    expect(row.status).toBe('fail')
    expect(row.detail).toContain('packages/i18n/dist/index.mjs')
    expect(row.fix).toBe('pnpm run build:packages')
  })

  it('built-packages checks the directory of a subpath pattern export', async () => {
    const manifests = () => [{ dir: 'packages/font', exports: { './files/*': './dist/files/*', './files/*.ttf': './dist/files/*.ttf' } }]
    const present = await rowOf('built-packages', healthyProbes({ packageManifests: manifests, exists: path => path === 'packages/font/dist/files' }))
    const absent = await rowOf('built-packages', healthyProbes({ packageManifests: manifests, exists: path => path !== 'packages/font/dist/files' }))

    expect(present.status).toBe('ok')
    expect(absent).toMatchObject({ status: 'fail', detail: 'missing dist files: packages/font/dist/files' })
  })

  it('built-packages ignores types-only conditions', async () => {
    const row = await rowOf('built-packages', healthyProbes({ exists: path => path !== 'packages/i18n/dist/index.d.mts' }))

    expect(row.status).toBe('ok')
  })

  it('built-packages ignores exports that do not point into ./dist/', async () => {
    const row = await rowOf('built-packages', healthyProbes({ exists: path => !path.startsWith('packages/source-only') }))

    expect(row.status).toBe('ok')
  })

  it('built-packages fails when i18n dist is older than the English yaml or missing', async () => {
    const stale = await rowOf('built-packages', healthyProbes({ newestMtime: dir => dir === 'packages/i18n/dist' ? 1000 : 2000 }))
    const missing = await rowOf('built-packages', healthyProbes({ newestMtime: dir => dir === 'packages/i18n/dist' ? undefined : 2000 }))

    expect(stale).toMatchObject({ status: 'fail', fix: 'pnpm -F @proj-airi/i18n build' })
    expect(missing.status).toBe('fail')
  })

  it('cubism-core fails per missing copy and gives the window-free setup command', async () => {
    for (const absent of cubismPaths) {
      const row = await rowOf('cubism-core', healthyProbes({ exists: path => path !== absent }))

      expect(row.status).toBe('fail')
      expect(row.detail).toContain(absent)
      expect(row.fix).toContain('pnpm qa:setup cubism')
    }
  })

  it('playwright warns when Chromium is missing or playwright-core is unresolvable', async () => {
    const missing = await rowOf('playwright', healthyProbes({ existsAbsolute: () => false }))
    const unresolved = await rowOf('playwright', healthyProbes({ chromiumExecutable: () => undefined }))

    expect(missing).toMatchObject({ status: 'warn', fix: 'pnpm exec playwright install chromium' })
    expect(unresolved.status).toBe('warn')
  })

  it('rigs warns when the Live2D rig or MMD model is unset and fails naming the path when set but invalid', async () => {
    const unset = await rowOf('rigs', healthyProbes({ env: {} }))
    const notDir = await rowOf('rigs', healthyProbes({ env: { AIRI_QA_RIG_FORBOOTH: 'C:/nonexistent' }, listRig: () => ({ isDirectory: false, models: [] }) }))
    const noModel = await rowOf('rigs', healthyProbes({ listRig: () => ({ isDirectory: true, models: [] }) }))
    const missingMmd = await rowOf('rigs', healthyProbes({ existsAbsolute: path => path !== '/models/chisa/chisa.pmx' }))
    const notPmx = await rowOf('rigs', healthyProbes({ env: { AIRI_QA_RIG_FORBOOTH: '/rigs/forbooth', AIRI_QA_MMD_MODEL: '/models/chisa' } }))

    expect(unset.status).toBe('warn')
    expect(unset.detail).toContain('AIRI_QA_RIG_FORBOOTH, AIRI_QA_MMD_MODEL unset')
    expect(notDir.status).toBe('fail')
    expect(notDir.detail).toContain('C:/nonexistent')
    expect(noModel.status).toBe('fail')
    expect(missingMmd.status).toBe('fail')
    expect(missingMmd.detail).toContain('/models/chisa/chisa.pmx')
    expect(notPmx.status).toBe('fail')
  })

  it('review-render warns with the setup command when MMD Tools does not load, and names each missing tool', async () => {
    const row = async (blender: { version: string, mmdTools: boolean } | null, ffmpeg: { h264: string | null } | null) =>
      rowOf('review-render', healthyProbes({ renderTools: async () => ({ blender, ffmpeg }) }))

    expect(await row({ version: '5.3.0', mmdTools: false }, { h264: 'libx264' })).toMatchObject({
      status: 'warn',
      detail: 'lab:motion3d review render cannot run: MMD Tools does not load in Blender 5.3.0',
      fix: 'Run pnpm qa:setup blender.',
    })
    expect((await row(null, { h264: null })).detail).toBe('lab:motion3d review render cannot run: blender is not on PATH; ffmpeg has no H.264 encoder (libopenh264, libx264, h264_videotoolbox)')
    expect((await row({ version: '5.3.0', mmdTools: true }, null))).toMatchObject({ status: 'warn', fix: 'Install an ffmpeg build with one of libopenh264, libx264, h264_videotoolbox.' })
    expect(await row({ version: '5.3.0', mmdTools: true }, { h264: 'h264_videotoolbox' })).toMatchObject({ status: 'ok', detail: expect.stringContaining('h264_videotoolbox') })
  })

  it('qa-store warns while QA output is local, fails on a store that does not answer, and warns on a stale link', async () => {
    const unset = await rowOf('qa-store', healthyProbes({ env: {}, qaOutput: () => ({ kind: 'directory', entries: 3 }) }))
    expect(unset).toMatchObject({ status: 'warn', detail: expect.stringContaining('stays in this checkout'), fix: expect.stringContaining('AIRI_QA_STORE') })
    const unlinked = await rowOf('qa-store', healthyProbes({ qaOutput: () => ({ kind: 'missing' }) }))
    expect(unlinked).toMatchObject({ status: 'warn', fix: 'Run pnpm qa:setup store.' })
    const dead = await rowOf('qa-store', healthyProbes({ probeWritable: () => 'did not answer within 5 s' }))
    expect(dead).toMatchObject({ status: 'fail', detail: expect.stringContaining('did not answer within 5 s') })
    const stale = await rowOf('qa-store', healthyProbes({ qaOutput: () => ({ kind: 'link', target: '/old/win32/repo' }) }))
    expect(stale).toMatchObject({ status: 'warn', detail: expect.stringContaining('not /store/win32/repo') })
  })

  it('stray-electron warns with the PIDs of this worktree\'s stage-tamagotchi electron processes only', async () => {
    const row = await rowOf('stray-electron', healthyProbes({ listProcesses: async () => [
      { pid: 41, commandLine: 'C:\\repo\\apps\\stage-tamagotchi\\node_modules\\Electron\\dist\\electron.exe .' },
      { pid: 42, commandLine: 'node electron-vite dev' },
      { pid: 43, commandLine: 'node apps/stage-tamagotchi/scripts/build.js' },
      { pid: 44, commandLine: 'C:\\repo-other\\apps\\stage-tamagotchi\\node_modules\\Electron\\dist\\electron.exe .' },
    ] }))

    expect(row.status).toBe('warn')
    expect(row.detail).toContain('41')
    expect(row.detail).not.toMatch(/42|43|44/)
  })

  it('stray-electron is ok when only other worktrees run stage-tamagotchi electron', async () => {
    const row = await rowOf('stray-electron', healthyProbes({ listProcesses: async () => [
      { pid: 44, commandLine: 'C:\\repo-other\\apps\\stage-tamagotchi\\node_modules\\Electron\\dist\\electron.exe .' },
    ] }))

    expect(row.status).toBe('ok')
  })

  it('stray-electron warns that it did not check when the process listing refuses outside a QA display', async () => {
    const row = await rowOf('stray-electron', healthyProbes({ listProcesses: async () => {
      throw new Error('Refusing to list processes on the host: AIRI_QA_DISPLAY_SESSION is not set.')
    } }))

    expect(row).toMatchObject({ status: 'warn', detail: 'not checked: Refusing to list processes on the host: AIRI_QA_DISPLAY_SESSION is not set.' })
    expect(row.fix).toContain('pnpm qa:display run -- pnpm qa:doctor')
  })

  it('turns a throwing probe into a fail row and still runs later checks', async () => {
    const rows = await runDoctor(healthyProbes({ packageManifests: () => {
      throw new Error('EACCES packages')
    } }))

    expect(rows.find(row => row.id === 'built-packages')).toMatchObject({ status: 'fail', detail: 'probe threw: EACCES packages' })
    expect(rows).toHaveLength(12)
  })

  it.each(['freebsd', 'linux'])('pointer-platform warns about separate pointer limitations on %s', async (platform) => {
    const row = await rowOf('pointer-platform', healthyProbes({ platform: () => platform }))

    expect(row.status).toBe('warn')
    expect(row.detail).toContain('no real-pointer input')
    expect(row.detail).toContain('cursor parking is Windows-only')
    expect(row.detail).toContain('stage-frame-budget readback is unmeasured')
    expect(row.detail).not.toContain('#2521')
    expect(row.fix).toContain('pnpm qa:display run --')
  })

  it('pointer-platform is ok on macOS when posted pointer events are allowed', async () => {
    const row = await rowOf('pointer-platform', healthyProbes({
      platform: () => 'darwin',
      macPointer: async () => ({ ok: true, warp: true, postEvents: true, responsibleApp: 'com.example.terminal', missing: [], screen: { width: 1440, height: 900 } }),
    }))

    expect(row.status).toBe('ok')
    expect(row.detail).toContain('drags the real cursor on a 1440x900 main display')
    expect(row.detail).toContain('cursor parking is Windows-only')
    expect(row.fix).toBe('')
  })

  it('pointer-platform warns on macOS and names the app that needs Accessibility when posted events are dropped', async () => {
    const missing = 'post-event access: macOS drops posted mouse events because com.example.terminal lacks Accessibility access'
    const row = await rowOf('pointer-platform', healthyProbes({
      platform: () => 'darwin',
      macPointer: async () => ({ ok: false, warp: true, postEvents: false, responsibleApp: 'com.example.terminal', missing: [missing], screen: { width: 1440, height: 900 } }),
    }))

    expect(row.status).toBe('warn')
    expect(row.detail).toContain('cursor warps still work')
    expect(row.detail).toContain(missing)
    expect(row.fix).toContain('Grant Accessibility to com.example.terminal')
  })

  it('pointer-platform is ok inside a Linux QA display when the KWin EIS backend is available', async () => {
    const row = await rowOf('pointer-platform', healthyProbes({
      platform: () => 'linux',
      sessionType: () => 'wayland',
      env: { AIRI_QA_DISPLAY: 'touch' },
      kwinPointer: async () => ({ ok: true, missing: [], screen: { x: 0, y: 0, width: 1920, height: 1080 } }),
    }))

    expect(row.status).toBe('ok')
    expect(row.detail).toContain('QA display "touch": qa:display pointer injects input through KWin EIS on a 1920x1080 output')
    expect(row.detail).toContain('stage-frame-budget readback is unmeasured')
    expect(row.detail).toContain('#2521')
  })

  it('pointer-platform warns inside a Linux QA display with the missing pointer prerequisites', async () => {
    const row = await rowOf('pointer-platform', healthyProbes({
      platform: () => 'linux',
      env: { AIRI_QA_DISPLAY: 'touch' },
      kwinPointer: async () => ({ ok: false, missing: ['libei.so.1: cannot open shared object file'] }),
    }))

    expect(row.status).toBe('warn')
    expect(row.detail).toContain('KWin EIS pointer backend is unavailable (libei.so.1: cannot open shared object file)')
    expect(row.fix).toContain('libei')
  })

  it('pointer-platform never probes KWin on Linux outside a QA display', async () => {
    const row = await rowOf('pointer-platform', healthyProbes({ platform: () => 'linux' }))

    expect(row.status).toBe('warn')
    expect(row.detail).toContain('linux outside the QA display')
  })

  it('pointer-platform names Wayland limitations only on Linux Wayland', async () => {
    const row = await rowOf('pointer-platform', healthyProbes({ platform: () => 'linux', sessionType: () => 'wayland' }))

    expect(row.status).toBe('warn')
    expect(row.detail).toContain('classic window only')
    expect(row.detail).toContain('click-through is disabled')
    expect(row.detail).toContain('polled cursor can stick stale (#2521)')
  })

  describe('with a hung probe', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    it('reports the hung check as fail after the bound instead of hanging', async () => {
      const result = runDoctor(healthyProbes({ listProcesses: () => new Promise(() => {}) }), { timeoutMs: 500 })
      await vi.advanceTimersByTimeAsync(500)
      const rows = await result

      expect(rows.find(row => row.id === 'stray-electron')).toMatchObject({ status: 'fail', detail: 'probe did not finish within 500 ms' })
    })
  })
})

describe('runWarm', () => {
  function runs(...results: WarmRunResult[]) {
    return vi.fn(async () => {
      const next = results.shift()
      if (!next)
        throw new Error('unexpected extra warm run')
      return next
    })
  }

  it('reports warm: ok when the first run passes', async () => {
    const run = runs({ exitCode: 0, output: '' })

    expect(await runWarm(run)).toMatchObject({ id: 'warm', status: 'ok', detail: 'warm: ok' })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('reruns once after the optimizer reload and reports warm: ok after reload', async () => {
    const run = runs({ exitCode: 1, output: '[vite] optimized dependencies changed. reloading' }, { exitCode: 0, output: '' })

    expect(await runWarm(run)).toMatchObject({ status: 'ok', detail: 'warm: ok after reload' })
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('reports any other failure verbatim without a rerun', async () => {
    const run = runs({ exitCode: 1, output: 'AssertionError: expected 1 to be 2\n' })

    expect(await runWarm(run)).toMatchObject({ status: 'fail', detail: 'AssertionError: expected 1 to be 2' })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('reports the second failure verbatim when the rerun also fails', async () => {
    const run = runs({ exitCode: 1, output: 'optimized dependencies changed' }, { exitCode: 1, output: 'TypeError: boom' })

    expect(await runWarm(run)).toMatchObject({ status: 'fail', detail: 'TypeError: boom' })
  })
})

describe('createSystemProbes', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'qa-tools-doctor-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('lists *.model3.json rig files at depth <= 2 only', () => {
    mkdirSync(join(root, 'rig', 'a', 'b', 'c'), { recursive: true })
    writeFileSync(join(root, 'rig', 'top.model3.json'), '')
    writeFileSync(join(root, 'rig', 'a', 'b', 'two.model3.json'), '')
    writeFileSync(join(root, 'rig', 'a', 'b', 'c', 'deep.model3.json'), '')

    const probes = createSystemProbes(root, {})

    expect(probes.listRig(join(root, 'rig')).models.sort()).toEqual(['a/b/two.model3.json', 'top.model3.json'])
    expect(probes.listRig(join(root, 'missing'))).toEqual({ isDirectory: false, models: [] })
  })

  it('reads dist exports from packages/*/package.json and newest mtimes by suffix', () => {
    mkdirSync(join(root, 'packages', 'demo', 'src'), { recursive: true })
    writeFileSync(join(root, 'packages', 'demo', 'package.json'), JSON.stringify({ exports: { '.': './dist/index.mjs' } }))
    writeFileSync(join(root, 'packages', 'demo', 'src', 'a.yaml'), '')

    const probes = createSystemProbes(root, {})

    expect(probes.packageManifests()).toEqual([{ dir: 'packages/demo', exports: { '.': './dist/index.mjs' } }])
    expect(probes.newestMtime('packages/demo/src', '.yaml')).toBeTypeOf('number')
    expect(probes.newestMtime('packages/demo/src', '.json')).toBeUndefined()
    expect(probes.newestMtime('packages/demo/dist', '')).toBeUndefined()
  })
})
