// PROTOTYPE, throwaway. Runs one model through a made-up motion under Ammo and under the prototype solver and
// prints cost, piercing and rest jitter for both.
//
//   node --import tsx src/prototype-secondary-solver/headless.ts <model.pmx> [ammo|prototype|both]

import type { MMD } from '@moeru/three-mmd'

import process from 'node:process'

import { readFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'

import { MMDLoader } from '@moeru/three-mmd'
import { ensureAmmo } from '@proj-airi/stage-ui-mmd/utils/ammo'
import { Euler, LoadingManager, Matrix4, Quaternion, Texture, TextureLoader, Vector3 } from 'three'

import { createPrototypeSecondaryPhysics } from './mmd-physics'

class NoTextures extends TextureLoader {
  override load(): Texture<HTMLImageElement> {
    return new Texture<HTMLImageElement>()
  }
}

if (typeof globalThis.ProgressEvent === 'undefined') {
  // The loader reports progress with an event Node does not have.
  (globalThis as unknown as { ProgressEvent: unknown }).ProgressEvent = class extends Event {}
}

async function load(path: string): Promise<MMD> {
  const bytes = await readFile(path)
  const manager = new LoadingManager()
  manager.addHandler(/.*/, new NoTextures(manager))
  const warn = console.warn
  console.warn = () => {}
  try {
    return await new MMDLoader(manager).loadAsync(`data:application/octet-stream;base64,${bytes.toString('base64')}`)
  }
  finally {
    console.warn = warn
  }
}

const HZ = 60
const MOVE_SECONDS = 8
const HOLD_SECONDS = 4

/** A walk-like motion on the standard bones, then the rest pose held still. */
function pose(mmd: MMD, t: number): void {
  // Eases in over the first second and out over the last, so the hold starts from a stop and not from a jump.
  const ease = Math.max(Math.min(t, 1, MOVE_SECONDS - t), 0)
  const set = (name: string, x: number, y: number, z: number): void => {
    mmd.mesh.skeleton.getBoneByName(name)?.quaternion.setFromEuler(new Euler(x * ease, y * ease, z * ease))
  }
  const stride = Math.sin(t * Math.PI * 2) * 0.9
  for (const suffix of ['', 'D']) {
    set(`右足${suffix}`, stride, 0, 0)
    set(`左足${suffix}`, -stride, 0, 0)
    set(`右ひざ${suffix}`, Math.max(-stride, 0) * -0.8, 0, 0)
    set(`左ひざ${suffix}`, Math.max(stride, 0) * -0.8, 0, 0)
  }
  set('上半身', 0.15 * Math.sin(t * 2.1), 0.35 * Math.sin(t * Math.PI), 0)
  set('下半身', 0, -0.25 * Math.sin(t * Math.PI), 0.1 * Math.sin(t * Math.PI * 2))
  set('頭', 0.35 * Math.sin(t * 5), 0.5 * Math.sin(t * 3.1), 0)
  const centre = mmd.mesh.skeleton.getBoneByName('センター')
  if (centre) {
    centre.userData.rest ??= centre.position.clone()
    centre.position.copy(centre.userData.rest as Vector3).add(new Vector3(Math.sin(t * Math.PI) * 1.2 * ease, Math.abs(Math.sin(t * Math.PI * 2)) * 0.4 * ease, 0))
  }
}

/** How much deeper than at rest the centre of a simulated body sits inside a bone-following body it may touch. */
function createPiercingMeasure(mmd: MMD): () => number {
  const { mesh, pmx } = mmd
  const bones = mesh.skeleton.bones
  const inverses = mesh.skeleton.boneInverses
  const offset = (index: number): Matrix4 => {
    const body = pmx.rigidBodies[index]
    const shape = new Matrix4().compose(new Vector3(...body.shapePosition), new Quaternion().setFromEuler(new Euler(body.shapeRotation[0], body.shapeRotation[1], body.shapeRotation[2], 'YXZ')), new Vector3(1, 1, 1))
    return new Matrix4().copy(inverses[body.boneIndex]).multiply(mesh.bindMatrix).multiply(shape)
  }
  const valid = pmx.rigidBodies.map((body, index) => ({ body, index })).filter(({ body }) => body.boneIndex >= 0 && body.boneIndex < bones.length)
  const still = valid.filter(({ body }) => body.physicsMode === 0 && body.collisionMask !== 0 && body.shapeType !== 1 && body.shapeSize[0] > 0)
  const moved = valid.filter(({ body }) => body.physicsMode !== 0 && body.collisionMask !== 0)
  const offsets = new Map(valid.map(({ index }) => [index, offset(index)]))
  const pairs = moved.flatMap(m => still
    .filter(s => ((1 << m.body.collisionGroup) & s.body.collisionMask) !== 0 && ((1 << s.body.collisionGroup) & m.body.collisionMask) !== 0)
    .map(s => ({ m, s })))
  const world = new Matrix4()
  const centre = new Vector3()
  const a = new Vector3()
  const b = new Vector3()
  const nearest = new Vector3()
  // A centre that starts inside a collider in the rest pose is the author's choice: only going deeper counts.
  const restDepth = new Map<object, number>()
  const measure = (record: boolean): number => {
    let deepest = 0
    for (const pair of pairs) {
      const { m, s } = pair
      centre.setFromMatrixPosition(world.copy(bones[m.body.boneIndex].matrixWorld).multiply(offsets.get(m.index)!))
      world.copy(bones[s.body.boneIndex].matrixWorld).multiply(offsets.get(s.index)!)
      const half = s.body.shapeType === 2 ? s.body.shapeSize[1] / 2 : 0
      a.set(0, half, 0).applyMatrix4(world)
      b.set(0, -half, 0).applyMatrix4(world)
      const along = b.clone().sub(a)
      const u = along.lengthSq() > 0 ? Math.min(Math.max(centre.clone().sub(a).dot(along) / along.lengthSq(), 0), 1) : 0
      nearest.copy(a).addScaledVector(along, u)
      // Depth of the body's centre inside the collider's surface: a centre inside is pierced whatever the body's size.
      const depth = s.body.shapeSize[0] - centre.distanceTo(nearest)
      if (record)
        restDepth.set(pair, Math.max(depth, 0))
      deepest = Math.max(deepest, depth - (restDepth.get(pair) ?? 0))
    }
    return deepest
  }
  mesh.updateMatrixWorld(true)
  measure(true)
  return () => measure(false)
}

async function run(path: string, kind: 'ammo' | 'prototype'): Promise<void> {
  const mmd = await load(path)
  const prototype = kind === 'prototype' ? createPrototypeSecondaryPhysics(mmd, { limitRelaxation: Number(process.env.RELAX ?? 0.16), restSagDegrees: Number(process.env.SAG ?? 0) }) : undefined
  if (prototype)
    mmd.physics = prototype
  else
    mmd.setPhysics(await ensureAmmo())
  const physics = mmd.physics!
  const piercing = createPiercingMeasure(mmd)
  const simulatedBones = [...new Set(mmd.pmx.rigidBodies.filter(body => body.physicsMode !== 0 && body.boneIndex >= 0).map(body => mmd.mesh.skeleton.bones[body.boneIndex]))]
  const last = simulatedBones.map(bone => bone.quaternion.clone())

  // How far each simulated bone turns from rest against its parent, set against the limit of the joint that hangs it.
  const pmxBones = mmd.pmx.bones
  const hang = new Map<number, number>()
  for (const joint of mmd.pmx.joints) {
    const a = mmd.pmx.rigidBodies[joint.rigidbodyIndexA]
    const b = mmd.pmx.rigidBodies[joint.rigidbodyIndexB]
    if (!a || !b || b.physicsMode === 0 || b.boneIndex < 0 || hang.has(b.boneIndex))
      continue
    if (pmxBones[b.boneIndex].parentBoneIndex !== a.boneIndex)
      continue
    let limit = 0
    for (let axis = 0; axis < 3; axis++)
      limit = joint.rotationMin[axis] > joint.rotationMax[axis] ? Math.PI : Math.max(limit, Math.abs(joint.rotationMin[axis]), Math.abs(joint.rotationMax[axis]))
    hang.set(b.boneIndex, limit)
  }
  const identity = new Quaternion()
  const bend = { lockedSum: 0, lockedMax: 0, lockedCount: 0, overSum: 0, overMax: 0, limitedCount: 0, usedSum: 0 }

  mmd.mesh.updateMatrixWorld(true)
  physics.reset?.()
  const frames = (MOVE_SECONDS + HOLD_SECONDS) * HZ
  const costs: number[] = []
  let deepest = 0
  let piercedFrames = 0
  let worstStretch = 0
  let worstAt = ''
  let restBone = ''
  let restTurn = 0
  let broken = false
  for (let frame = 0; frame < frames; frame++) {
    const t = frame / HZ
    pose(mmd, t)
    mmd.mesh.updateMatrixWorld(true)
    const start = performance.now()
    physics.update(1 / HZ)
    costs.push(performance.now() - start)
    mmd.mesh.updateMatrixWorld(true)
    const depth = piercing()
    deepest = Math.max(deepest, depth)
    if (depth > 0.05)
      piercedFrames++
    if (prototype) {
      const stats = prototype.stats()
      if (stats.worstStretch > worstStretch) {
        worstStretch = stats.worstStretch
        worstAt = `t=${t.toFixed(2)} ${stats.worstStretchBone}`
      }
    }
    if (t > 1 && t < MOVE_SECONDS) {
      for (const [boneIndex, limit] of hang) {
        const angle = mmd.mesh.skeleton.bones[boneIndex].quaternion.angleTo(identity)
        if (limit < 1e-3) {
          bend.lockedSum += angle
          bend.lockedMax = Math.max(bend.lockedMax, angle)
          bend.lockedCount++
        }
        else if (limit < Math.PI) {
          bend.usedSum += angle / limit
          bend.overSum += Math.max(angle - limit, 0)
          bend.overMax = Math.max(bend.overMax, angle - limit)
          bend.limitedCount++
        }
      }
    }
    simulatedBones.forEach((bone, index) => {
      if (Number.isNaN(bone.quaternion.x))
        broken = true
      // Jitter: how far any simulated bone still turns per frame in the last quarter second of standing still.
      if (t >= MOVE_SECONDS + HOLD_SECONDS - 0.25 && bone.quaternion.angleTo(last[index]) > restTurn) {
        restTurn = bone.quaternion.angleTo(last[index])
        restBone = `${bone.name} t=${t.toFixed(2)}`
      }
      last[index].copy(bone.quaternion)
    })
  }
  costs.sort((x, y) => x - y)
  const mean = costs.reduce((sum, cost) => sum + cost, 0) / costs.length
  console.info(`${kind.padEnd(9)} mean ${mean.toFixed(2)} ms  p95 ${costs[Math.floor(costs.length * 0.95)].toFixed(2)} ms  max ${costs.at(-1)!.toFixed(2)} ms | deepest body centre in a collider ${deepest.toFixed(2)}, frames pierced ${piercedFrames}/${frames} | rest turn ${(restTurn * 180 / Math.PI).toFixed(3)} deg/frame${prototype ? ` | worst stretch ${(worstStretch * 100).toFixed(1)}%` : ''}${broken ? ' | NaN!' : ''}`)
  const degrees = (radians: number): string => (radians * 180 / Math.PI).toFixed(2)
  console.info(`           locked joints bend mean ${degrees(bend.lockedSum / (bend.lockedCount || 1))} max ${degrees(bend.lockedMax)} deg | limited joints use ${(bend.usedSum / (bend.limitedCount || 1) * 100).toFixed(0)}% of their limit on average, pass it by mean ${degrees(bend.overSum / (bend.limitedCount || 1))} max ${degrees(bend.overMax)} deg`)
  console.info('           rest turn at', restBone, '| worst stretch at', worstAt)
  if (prototype)
    console.info('          ', JSON.stringify(prototype.stats()))
  mmd.dispose()
}

async function main(): Promise<void> {
  const [path, which = 'both'] = process.argv.slice(2)
  if (!path)
    throw new Error('Usage: headless.ts <model.pmx> [ammo|prototype|both]')
  if (which !== 'ammo')
    await run(path, 'prototype')
  if (which !== 'prototype')
    await run(path, 'ammo')
}

void main()
