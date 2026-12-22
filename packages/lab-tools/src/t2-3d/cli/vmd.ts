import type { Motion3dCliContext } from '../../../bin/motion3d'

import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import { MotionTraceRefusal, readTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'
import { loadHeadlessMMD } from '@proj-airi/qa-tools/t2-3d/runner/loader'

import { frameRigFromMMD } from '../frames/model'
import { FramePoseRefusal, unposedBones } from '../frames/pose'
import { encodeVmd, VMD_FPS, vmdBoneKeys, VmdRefusal } from '../frames/vmd'

export const usage = 'Usage: lab:motion3d vmd <run directory> --model <pmx> --out <file.vmd>'

export class VmdUsageError extends Error {
  override readonly name = 'VmdUsageError'
}

function parse(args: readonly string[], cwd: string) {
  const values = new Map<string, string>()
  let run: string | null = null
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      if (!args[i + 1] || args[i + 1].startsWith('--'))
        throw new VmdUsageError(`${args[i]} needs a value`)
      values.set(args[i].slice(2), args[++i])
    }
    else if (run === null) {
      run = resolve(cwd, args[i])
    }
    else {
      throw new VmdUsageError(`unexpected argument ${args[i]}`)
    }
  }
  const unknown = [...values.keys()].filter(key => key !== 'model' && key !== 'out')
  const model = values.get('model')
  const out = values.get('out')
  if (!run || !model || !out || unknown.length)
    throw new VmdUsageError(unknown.length ? `unknown option --${unknown[0]}` : 'a run directory, --model and --out are required')
  if (!out.toLowerCase().endsWith('.vmd'))
    throw new VmdUsageError('--out must end in .vmd')
  return { run, model: resolve(cwd, model), out: resolve(cwd, out) }
}

/** What `writeRunVmd` wrote, for the command's report. */
export interface RunVmd {
  keyed: string[]
  frames: number
  ikOff: string[]
  scoredFrom: number
  unposed: string[]
}

/**
 * Writes one stored headless run as a VMD body motion for the run's PMX. Refuses a model that is not the run's. Bones
 * are posed from the trace alone, as `clip --pose trace` poses them, so a run from an older commit still exports.
 */
export async function writeRunVmd(run: string, model: string, out: string): Promise<RunVmd> {
  const input = await readTrace(join(run, 'trace.json'))
  const loaded = await loadHeadlessMMD(model)
  try {
    if (loaded.assetSha256 !== input.trace.rig.assetSha256)
      throw new VmdUsageError(`the model hashes to ${loaded.assetSha256}, the run's rig to ${input.trace.rig.assetSha256 ?? 'nothing'}`)
    const rig = frameRigFromMMD(loaded.mmd)
    const keys = vmdBoneKeys(rig, input)
    const keyed = new Set(keys.map(key => key.bone))
    // The trace holds the pose after the app's IK solve. An IK chain with a keyed link would solve again toward its
    // unkeyed target on playback and pull the keyed legs away, so each such chain is switched off.
    const pmx = loaded.mmd.pmx
    const ikOff = pmx.bones.filter(bone => bone.ik?.links.some(link => keyed.has(pmx.bones[link.target]?.name ?? ''))).map(bone => bone.name)
    const file = encodeVmd({ modelName: pmx.header.modelName, keys, ikOff })
    await mkdir(dirname(out), { recursive: true })
    await writeFile(out, file)
    const unposed = unposedBones(rig, new Set(input.trace.rig.bones)).map(index => rig.bones[index].name)
    return { keyed: [...keyed], frames: Math.ceil(input.trace.frames / 2), ikOff, scoredFrom: input.trace.scoredFrom, unposed }
  }
  finally {
    loaded.dispose()
  }
}

/**
 * `lab:motion3d vmd`: one stored headless run as a VMD body motion for the run's PMX, to review in MikuMikuDance or
 * Blender's mmd_tools with materials, the face and physics. Exit 0 when the file is written, 2 on a usage error, an
 * unreadable run, a model that is not the run's, or a trace VMD cannot hold; 130 on interrupt.
 */
export async function vmdMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  try {
    const options = parse(args, context.cwd)
    const written = await writeRunVmd(options.run, options.model, options.out)
    console.info(`vmd ${options.run}: ${written.keyed.length} bones x ${written.frames} frames at ${VMD_FPS} fps (every second trace frame) to ${options.out}`)
    console.info(`  keyed: ${written.keyed.join(', ')}`)
    console.info(`  IK off from frame 0: ${written.ikOff.length ? written.ikOff.join(', ') : 'none'}`)
    console.info(`  scoring starts at ${written.scoredFrom.toFixed(2)} s, VMD frame ${Math.round(written.scoredFrom * VMD_FPS)}; earlier frames are warm-up`)
    if (written.unposed.length)
      console.info(`  skinned bones the trace does not pose stay at bind under their parent, and a twist bone's turn stays on the joint below it: ${written.unposed.join(', ')}`)
    console.info('  omitted: face morphs, lip sync and the app\'s frame pacing; physics bones are left to the player\'s physics')
    return 0
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    if (!(error instanceof VmdUsageError) && !(error instanceof VmdRefusal) && !(error instanceof FramePoseRefusal) && !(error instanceof MotionTraceRefusal))
      throw error
    console.error(`lab:motion3d vmd: ${errorMessageFrom(error) ?? 'refused'}${error instanceof VmdUsageError ? `\n${usage}` : ''}`)
    return 2
  }
}
