import type { MeasuredReport } from '../measured-contact'

import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MemoryReviewStore } from '@proj-airi/lab-tools/t2-3d/review/store'
import { DEFAULT_HANG_DEGREES } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { PoseRecorder } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import { SimulatedCaptureRecorder } from '@proj-airi/qa-tools/t2-3d/simulated-capture'
import { poseBinding, sealCapture } from '@proj-airi/qa-tools/t2-3d/simulated-capture-check'
import { Bone, BufferGeometry, Skeleton, SkinnedMesh, Vector3 } from 'three'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ModelIndex } from './model-index'
import { ReplayFolder } from './replays'
import { ReviewSite } from './site'

const ASSET = 'c'.repeat(64)
const X = new Vector3(1, 0, 0)

/** Writes a one-second capture run of a two-bone rig to `dir`: the arm turns by `arm`, and physics turns the hair by `hang`. */
async function writeRun(dir: string, { arm = 0.1, hang = 0.3, gitSha = 'c0ffee00aa', hangDegrees }: { arm?: number, hang?: number, gitSha?: string, hangDegrees?: number } = {}) {
  const bones = ['arm', 'hair'].map((name) => {
    const bone = new Bone()
    bone.name = name
    return bone
  })
  bones[0].add(bones[1])
  const mesh = new SkinnedMesh(new BufferGeometry())
  mesh.add(bones[0])
  mesh.bind(new Skeleton(bones))
  const poses = new PoseRecorder(mesh, { physicsOwned: [1], afterPhysics: [] })
  const capture = new SimulatedCaptureRecorder()
  for (let frame = 0; frame < 60; frame++) {
    bones[0].quaternion.setFromAxisAngle(X, arm * frame)
    poses.posed()
    bones[1].quaternion.setFromAxisAngle(X, hang * frame)
    poses.stepped()
    capture.onFrame(frame, mesh)
  }
  const scenario = { id: 'walk', class: 'walk' as const, seed: 1 }
  const pose = poses.finish({ source: { scenario, gitSha, dirty: false }, assetSha256: ASSET, hz: 60, scoredFrom: 0 })
  const simulated = sealCapture(capture.finish(mesh, {
    source: { scenario, scenarioVersion: 3, seconds: 1, warmupSeconds: 0, recipe: {}, gitSha, dirty: false },
    solver: { backend: 'secondary', hangDegrees: hangDegrees ?? hang },
    assetSha256: ASSET,
    pose: poseBinding(pose),
    hz: 60,
    scoredFrom: 0,
    capturedAt: '2026-12-13T10:00:00.000Z',
    omitted: ['morphs'],
  }))
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'pose.json'), JSON.stringify(pose.header))
  await writeFile(join(dir, 'pose.bin'), pose.data)
  await writeFile(join(dir, 'simulated.json'), JSON.stringify(simulated.header))
  await writeFile(join(dir, 'simulated.bin'), simulated.data)
}

let folder: string
let replays: ReplayFolder

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'motion-review-replays-'))
  replays = new ReplayFolder(join(folder, 'replays'))
  await writeRun(join(folder, 'hang-0'), { hang: 0 })
  await writeRun(join(folder, 'hang-30'), { hang: 0.5, gitSha: 'f1bed000cc' })
})

afterEach(async () => {
  await rm(folder, { recursive: true })
})

describe('replay folder', () => {
  it('adds two runs of one body motion and lists what tells their sides apart', async () => {
    const id = await replays.add(join(folder, 'hang-0'), join(folder, 'hang-30'), new Date('2026-12-13T11:00:00.000Z'))

    const [view] = await replays.list()
    expect(view).toMatchObject({ id, createdAt: '2026-12-13T11:00:00.000Z', problem: null, assetSha256: ASSET, frames: 60 })
    expect(view.problem === null && view.sides.map(side => [side.key, side.gitSha, side.hangDegrees])).toEqual([['a', 'c0ffee00aa', 0], ['b', 'f1bed000cc', 0.5]])
  })

  it('gives the same two captures again the replay they already make', async () => {
    const id = await replays.add(join(folder, 'hang-0'), join(folder, 'hang-30'))

    expect(await replays.add(join(folder, 'hang-0'), join(folder, 'hang-30'))).toBe(id)
    expect((await replays.list()).map(view => view.id)).toEqual([id])
  })

  it('gives two imports of one pair at once one whole replay', async () => {
    const ids = await Promise.all([0, 1, 2].map(() => replays.add(join(folder, 'hang-0'), join(folder, 'hang-30'))))

    expect(new Set(ids).size).toBe(1)
    const [view] = await replays.list()
    expect(view).toMatchObject({ id: ids[0], problem: null })
    expect(await readdir(join(folder, 'replays'))).toEqual([ids[0]])
  })

  it('refuses a replay whose pose header changed since it was added', async () => {
    const id = await replays.add(join(folder, 'hang-0'), join(folder, 'hang-30'))
    const file = join(folder, 'replays', id, 'a.pose.json')
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), scoredFrom: 0.5 }))

    expect(await replays.list()).toEqual([{ id, createdAt: expect.any(String), problem: expect.stringMatching(/another recording's header/) }])
    expect(await replays.file(id, 'a', 'pose.json')).toBeUndefined()
  })

  it('refuses runs of different body motion and writes nothing', async () => {
    await writeRun(join(folder, 'other-arm'), { arm: 0.2 })

    await expect(replays.add(join(folder, 'hang-0'), join(folder, 'other-arm'))).rejects.toThrow(/body motion/)
    expect(await replays.list()).toEqual([])
  })

  it('refuses a run without its capture', async () => {
    await rm(join(folder, 'hang-30', 'simulated.bin'))

    await expect(replays.add(join(folder, 'hang-0'), join(folder, 'hang-30'))).rejects.toThrow(/run B has no simulated.bin/)
  })

  it('lists a replay whose capture was cut short since with the reason, and serves none of its files', async () => {
    const id = await replays.add(join(folder, 'hang-0'), join(folder, 'hang-30'))
    const file = join(folder, 'replays', id, 'b.simulated.bin')
    await truncate(file, (await readFile(file)).byteLength - 4)

    const [view] = await replays.list()
    expect(view).toEqual({ id, createdAt: expect.any(String), problem: expect.stringMatching(/truncated/) })
  })

  it('refuses to take a damaged replay as made when its runs are added again', async () => {
    const id = await replays.add(join(folder, 'hang-0'), join(folder, 'hang-30'))
    const file = join(folder, 'replays', id, 'b.simulated.bin')
    await truncate(file, (await readFile(file)).byteLength - 4)

    await expect(replays.add(join(folder, 'hang-0'), join(folder, 'hang-30'))).rejects.toThrow(/exists but cannot be played/)
  })

  it('refuses to take a replay as made when its manifest names another id', async () => {
    const id = await replays.add(join(folder, 'hang-0'), join(folder, 'hang-30'))
    const manifest = join(folder, 'replays', id, 'replay.json')
    await writeFile(manifest, JSON.stringify({ ...JSON.parse(await readFile(manifest, 'utf8')), id: 'walk-s1-000000000000' }))

    await expect(replays.add(join(folder, 'hang-0'), join(folder, 'hang-30'))).rejects.toThrow(/names another replay/)
  })

  it('refuses a replay whose files became another pair that holds together, so one id never serves two replays', async () => {
    const id = await replays.add(join(folder, 'hang-0'), join(folder, 'hang-30'))
    const dir = join(folder, 'replays', id)
    for (const file of ['pose.json', 'pose.bin', 'simulated.json', 'simulated.bin']) {
      const [a, b] = await Promise.all(['a', 'b'].map(side => readFile(join(dir, `${side}.${file}`))))
      await writeFile(join(dir, `a.${file}`), b)
      await writeFile(join(dir, `b.${file}`), a)
    }

    expect(await replays.list()).toEqual([{ id, createdAt: expect.any(String), problem: expect.stringMatching(/not the ones its id names/) }])
    expect(await replays.file(id, 'a', 'simulated.bin')).toBeUndefined()
  })
})

/** A secondary report of the run in `run`, as `qa:motion3d run --secondary-report` writes one, with `change` applied. */
async function writeReport(run: string, change: (report: MeasuredReport) => void = () => {}): Promise<string> {
  const poseRecording = createHash('sha256').update(await readFile(join(run, 'pose.json'))).update(await readFile(join(run, 'pose.bin'))).digest('hex')
  const simulated = JSON.parse(await readFile(join(run, 'simulated.json'), 'utf8')) as { pose: { performerSha256: string } }
  const interval = { from: 0.5, to: 0.55, seconds: 0.0667, peakDepth: 0.2 }
  const written = {
    kind: 'motion3d-secondary-report' as const,
    version: 4 as const,
    recipe: { scenario: 'walk', scenarioVersion: 3, seed: 1, seconds: 1, warmupSeconds: 0, hz: 60 as const, solver: 'secondary' as 'bullet' | 'secondary', knobs: {}, timeline: [], discontinuities: [] },
    revision: { harness: { gitSha: 'c0ffee00aa', dirty: false }, baseline: null },
    rig: { assetSha256: ASSET, bones: 2, vertices: 0 },
    frames: { warmup: 0, scored: 60, measured: 60 },
    digests: { traceBlocks: 'x', performer: simulated.pose.performerSha256, poseRecording, simulatedRotations: 'y' },
    armGarment: {
      status: 'crossed' as const,
      missing: [],
      garments: [],
      contact: { frames: 60, crossedFrames: 4, cases: [{ side: 'left' as const, segment: 'forearm' as const, piece: 'garment-0', frames: 4, longest: interval, triangles: [{ triangle: 7, material: 'coat', frames: 4, intervals: [interval] }] }] },
    },
  }
  // The report holds more than the inspector reads; the extra fields stay in the file.
  const report: MeasuredReport = written
  change(report)
  const file = join(run, 'secondary-report.json')
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`)
  return file
}

describe('replay reports', () => {
  beforeEach(async () => {
    await writeRun(join(folder, 'default'), { hangDegrees: DEFAULT_HANG_DEGREES })
  })

  it('takes the report of the captured run, lists the side as measured and joins the report to the id', async () => {
    const plain = await replays.add(join(folder, 'default'), join(folder, 'hang-30'))
    const report = await writeReport(join(folder, 'default'))
    const id = await replays.add(join(folder, 'default'), join(folder, 'hang-30'), new Date(), { a: report })
    expect(id).not.toBe(plain)
    const view = (await replays.list()).find(each => each.id === id)
    expect(view?.problem === null && view.sides.map(side => side.measured)).toEqual([{ status: 'crossed', crossedFrames: 4, scoredFrames: 60 }, null])
    expect(new Uint8Array((await replays.file(id, 'a', 'secondary-report.json'))!)).toEqual(new Uint8Array(await readFile(report)))
    expect(await replays.file(id, 'b', 'secondary-report.json')).toBeUndefined()
    // The same runs and report again are the replay already made.
    expect(await replays.add(join(folder, 'default'), join(folder, 'hang-30'), new Date(), { a: report })).toBe(id)
  })

  it('refuses a report of another run and writes nothing', async () => {
    const run = join(folder, 'default')
    const refusals: [(report: MeasuredReport) => void, RegExp][] = [
      [report => report.revision.harness.gitSha = 'f1bed000cc', /another commit/],
      [report => report.revision.harness.dirty = true, /another commit, or a dirty one/],
      [report => report.digests.poseRecording = '0'.repeat(64), /another pose recording/],
      [report => report.recipe.seed = 2, /another recipe/],
      [report => report.recipe.solver = 'bullet', /it ran bullet/],
      [report => Object.assign(report, { kind: 'motion3d-run-summary' }), /not a secondary report v4/],
      [report => Object.assign(report, { version: 2 }), /not a secondary report v4/],
      [report => report.frames.scored = 59, /frames do not match/],
      [report => report.frames.measured = 59, /incomplete/],
      [report => report.armGarment.contact!.cases[0].triangles[0].intervals[0].to = 1, /outside the scored frames/],
    ]
    for (const [change, refusal] of refusals)
      await expect(replays.add(run, join(folder, 'hang-30'), new Date(), { a: await writeReport(run, change) })).rejects.toThrow(refusal)
    // A capture at another hang than a report runs.
    await expect(replays.add(join(folder, 'hang-0'), join(folder, 'hang-30'), new Date(), { a: await writeReport(join(folder, 'hang-0')) })).rejects.toThrow(/hang 0°/)
    expect(await readdir(join(folder, 'replays')).catch(() => [])).toEqual([])
  })

  it('lists a replay whose stored report changed since as a problem and serves nothing of it', async () => {
    const id = await replays.add(join(folder, 'default'), join(folder, 'hang-30'), new Date(), { a: await writeReport(join(folder, 'default')) })
    const stored = join(folder, 'replays', id, 'a.secondary-report.json')
    const changed = JSON.parse(await readFile(stored, 'utf8'))
    changed.armGarment.contact.crossedFrames = 0
    await writeFile(stored, JSON.stringify(changed))
    expect((await replays.list())[0]).toMatchObject({ id, problem: expect.stringMatching(/not the ones its id names/) })
    expect(await replays.file(id, 'a', 'pose.json')).toBeUndefined()
    // Removing it is a change too.
    await rm(stored)
    expect((await replays.list())[0]).toMatchObject({ id, problem: expect.stringMatching(/not the ones its id names/) })
  })
})

describe('replays on the motion review site', () => {
  it('lists the replays and serves each side\'s files by name', async () => {
    const id = await replays.add(join(folder, 'hang-0'), join(folder, 'hang-30'))
    await mkdir(join(folder, 'page'))
    const site = new ReviewSite({ store: new MemoryReviewStore(), models: new ModelIndex([]), judge: 'owner', page: join(folder, 'page'), replays })
    const url = await site.listen(0, '127.0.0.1')
    try {
      const listed = await fetch(new URL('/api/replays', url))
      expect((await listed.json() as { id: string }[]).map(view => view.id)).toEqual([id])

      const served = await fetch(new URL(`/api/replays/${id}/files/b.simulated.bin`, url))
      expect(new Uint8Array(await served.arrayBuffer())).toEqual(new Uint8Array(await readFile(join(folder, 'hang-30', 'simulated.bin'))))
      for (const name of ['c.pose.json', 'a.trace.json', 'a.simulated.bin.extra'])
        expect((await fetch(new URL(`/api/replays/${id}/files/${name}`, url))).status).toBe(404)
      expect((await fetch(new URL('/api/replays/unknown/files/a.pose.json', url))).status).toBe(404)
    }
    finally {
      await site.close()
    }
  })
})
