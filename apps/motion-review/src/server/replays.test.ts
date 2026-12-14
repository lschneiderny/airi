import { mkdir, mkdtemp, readdir, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MemoryReviewStore } from '@proj-airi/lab-tools/t2-3d/review/store'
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

/** Writes a two-frame capture run of a two-bone rig to `dir`: the arm turns by `arm`, and physics turns the hair by `hang`. */
async function writeRun(dir: string, { arm = 0.1, hang = 0.3, gitSha = 'c0ffee00aa' } = {}) {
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
  for (let frame = 0; frame < 2; frame++) {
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
    solver: { backend: 'secondary', hangDegrees: hang },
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
    expect(view).toMatchObject({ id, createdAt: '2026-12-13T11:00:00.000Z', problem: null, assetSha256: ASSET, frames: 2 })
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
