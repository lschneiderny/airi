import type { LibraryTrialCue, LibraryTrialFrame } from '@proj-airi/motion-driver-humanoid/library'
import type { Foot, MotionLibrary, Vec3 } from '@proj-airi/motion-library'

import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { ViewCamera } from '../frames/render'
import type { TrialBody } from '../trial/bodies'
import type { SupportFrame } from '../trial/reversal'

import process from 'node:process'

import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'
import { ARRIVE_TOLERANCE, createLibraryTrial, createRigSolver, LIBRARY_ARM_HANG } from '@proj-airi/motion-driver-humanoid/library'
import { loadMotionLibrary, MAX_ROOT_SPEED } from '@proj-airi/motion-library'

import { chooseClipCodec, findOnPath, isExecutableFile } from '../frames/clip'
import { drawText, GLYPH_HEIGHT } from '../frames/font'
import { cameraToward, framingFor, rasterize, VIEW_CAMERAS } from '../frames/render'
import { loadMMDBody, loadVRMBody } from '../trial/bodies'
import { createContactMeasure } from '../trial/measure'
import { readReversal, strideTowardOldGoal } from '../trial/reversal'

export const usage = 'Usage: lab:motion3d trial [--mmd <pmx>] [--vrm <vrm>] --out <dir> [--scene default|performance|bow|idle] [--style-energy=<-1..1>] [--arm-carry=<deg>] [--seed <n>] [--distance <leg lengths>] [--urgency <0-1>] [--rest-phase <s>] [--wave-side right|left|none] [--wave-at <s>] [--goal-at <s>] [--seconds <s>] [--reverse-to <leg lengths> [--reverse-at <s>] [--reverse-strike left|right|none] [--reverse-update before|after]] [--speech none|phrases|retimed|interrupted|late] [--repeat] [--video]'

const HZ = 60
/** Seconds she rests before scene time 0. Cue times are scene times. */
const WARMUP_SECONDS = 1
const VIDEO_HZ = 30
const PANEL = { width: 360, height: 480 }
const HEADER = 3 * (GLYPH_HEIGHT + 2) * 2
/** The director keeps a goal this long before a new one may replace it, so a reversal comes after it by default. */
const GOAL_DWELL_SECONDS = 3.2
/** A planted pivot of the final body further than this from its anchor, across or up, fails the trial. Leg lengths. */
const CONTACT_LIMIT = 0.01
/** A leg falling this far short of its anchor fails the trial. Leg lengths. */
const REACH_LIMIT = 0.01

class TrialUsageError extends Error {}

const SCENES = ['default', 'performance', 'bow', 'idle'] as const
type Scene = typeof SCENES[number]
/**
 * Speech in the performance scene: none (the issue 371 scene with its acts), the three phrases from 17.4 s, the phrases
 * with stresses that move while she speaks, the phrases stopped during a beat's preparation, and the phrases whose last
 * stresses arrive with little warning.
 */
const SPEECH = ['none', 'phrases', 'retimed', 'interrupted', 'late'] as const
type Speech = typeof SPEECH[number]
/** The app's `SPEECH_LEAD_LIMIT_MS`, seconds. */
const SPEECH_LEAD_LIMIT = 0.15
/** Seconds after a beat's stress before its hand counts as back at rest for the next beat on that hand. */
const BEAT_REST_SECONDS = 0.8
/** Scene seconds at which her first phrase could start, and how long the three phrases last. */
const PHRASES_AT = 17.4
const PHRASES_SECONDS = 10.55
/** The stresses of the qa:motion3d performance scenario's three phrases: seconds after the first could start, strength. */
const PHRASE_STRESSES: readonly (readonly [number, number])[] = [
  [0.58, 0.79],
  [1.32, 0.51],
  [2.25, 0.7],
  [3.74, 0.62],
  [4.83, 0.92],
  [5.49, 0.52],
  [6.21, 0.65],
  [7.83, 0.73],
  [8.78, 0.54],
  [9.94, 0.87],
]

function parse(args: readonly string[], cwd: string) {
  const { values } = parseArgs({
    args: [...args],
    options: {
      'mmd': { type: 'string' },
      'vrm': { type: 'string' },
      'out': { type: 'string' },
      'seed': { type: 'string', default: '1' },
      'distance': { type: 'string', default: '4.6' },
      'urgency': { type: 'string', default: '0.5' },
      'rest-phase': { type: 'string', default: '0' },
      'wave-side': { type: 'string', default: 'right' },
      'wave-at': { type: 'string', default: '2.4' },
      'goal-at': { type: 'string', default: '1' },
      'seconds': { type: 'string', default: '8' },
      'reverse-to': { type: 'string' },
      'reverse-at': { type: 'string' },
      'reverse-strike': { type: 'string', default: 'none' },
      'reverse-update': { type: 'string', default: 'after' },
      'scene': { type: 'string', default: 'default' },
      'style-energy': { type: 'string', default: '0' },
      'arm-carry': { type: 'string', default: '0' },
      'speech': { type: 'string', default: 'none' },
      'repeat': { type: 'boolean', default: false },
      'video': { type: 'boolean', default: false },
    },
  })
  if (!values.out || (!values.mmd && !values.vrm))
    throw new TrialUsageError(usage)
  const number = (name: keyof typeof values) => {
    const value = Number(values[name])
    if (!Number.isFinite(value))
      throw new TrialUsageError(`--${name} must be a number`)
    return value
  }
  const side = values['wave-side']
  if (!['right', 'left', 'none'].includes(side!))
    throw new TrialUsageError('--wave-side must be right, left or none')
  const strike = values['reverse-strike']
  if (!['right', 'left', 'none'].includes(strike!))
    throw new TrialUsageError('--reverse-strike must be right, left or none')
  if (!['before', 'after'].includes(values['reverse-update']!))
    throw new TrialUsageError('--reverse-update must be before or after')
  const goalAt = number('goal-at')
  const scene = values.scene!
  if (!SCENES.includes(scene as Scene))
    throw new TrialUsageError(`--scene must be one of ${SCENES.join(', ')}`)
  if (!SPEECH.includes(values.speech as Speech))
    throw new TrialUsageError(`--speech must be one of ${SPEECH.join(', ')}`)
  if (values.speech !== 'none' && scene !== 'performance')
    throw new TrialUsageError('--speech needs --scene performance')
  const sceneSeconds = { default: null, performance: 30, bow: 8, idle: 90 }[scene as Scene]
  // The performance scene walks the spec's 6.8 leg lengths, so its 8.38 s glance falls mid-stride.
  const sceneDistance = scene === 'performance' ? 6.8 : null
  return {
    scene: scene as Scene,
    style: { energy: number('style-energy'), armCarry: number('arm-carry') },
    mmd: values.mmd ? resolve(cwd, values.mmd) : null,
    vrm: values.vrm ? resolve(cwd, values.vrm) : null,
    out: resolve(cwd, values.out),
    seed: number('seed'),
    distance: args.some(arg => arg.startsWith('--distance')) || sceneDistance === null ? number('distance') : sceneDistance,
    urgency: number('urgency'),
    restPhase: number('rest-phase'),
    waveSide: side as 'right' | 'left' | 'none',
    waveAt: number('wave-at'),
    goalAt,
    seconds: args.some(arg => arg.startsWith('--seconds')) || sceneSeconds === null ? number('seconds') : sceneSeconds,
    reverse: values['reverse-to'] === undefined
      ? null
      : {
          to: number('reverse-to'),
          at: values['reverse-at'] === undefined ? goalAt + GOAL_DWELL_SECONDS : number('reverse-at'),
          strike: strike as Foot | 'none',
          update: values['reverse-update'] as 'before' | 'after',
        },
    speech: values.speech as Speech,
    repeat: values.repeat,
    video: values.video,
  }
}

type TrialOptions = ReturnType<typeof parse>

/**
 * She starts at the origin facing +X along her stage line; her right is +Z, toward the camera. The camera stands at
 * about (x, 1.5, 8) in leg lengths: the viewer she turns to.
 */
function cues(options: TrialOptions): LibraryTrialCue[] {
  const at = (time: number) => WARMUP_SECONDS + time
  if (options.scene === 'performance') {
    // The spec's 30-second performance with ordinary attention: no gaze is forced, and the director plays every act.
    const viewer: Vec3 = [options.distance, 1.5, 8]
    const walk: LibraryTrialCue[] = [
      { at: at(2.25), kind: 'look', target: [2, 1.4, 3], until: at(4) },
      { at: at(4.25), kind: 'goal', x: options.distance, urgency: options.urgency },
      { at: at(8.38), kind: 'look', target: [1, 1.5, 3.5], until: at(9.4) },
      { at: at(12.5), kind: 'look', target: viewer, until: at(30) },
    ]
    if (options.speech === 'none') {
      return [
        ...walk,
        { at: at(17.6), kind: 'nod' },
        { at: at(19.8), kind: 'wave', target: viewer },
        { at: at(25), kind: 'touch', region: 'right' },
        { at: at(28.3), kind: 'nod' },
      ]
    }
    // The spec's three phrases from 17.4 s, with the stresses of the qa:motion3d performance scenario, then the nod.
    const stress = (offset: number, strength: number) => ({ at: at(PHRASES_AT + offset), strength })
    const phrases = PHRASE_STRESSES.map(([offset, strength]) => stress(offset, strength))
    const speech: LibraryTrialCue[] = []
    if (options.speech === 'late') {
      // She opens on a stress 0.12 s in, sooner than a beat can prepare, so her first sound waits for the rest of its
      // preparation. The third phrase's stresses become known only as it starts, the first with 0.15 s of warning.
      const opening = [stress(0.12, 0.79), ...phrases.slice(1).filter(accent => accent.at < at(PHRASES_AT + 7.5))]
      speech.push({ at: at(PHRASES_AT), kind: 'speak', accents: opening, until: at(PHRASES_AT + PHRASES_SECONDS) })
      speech.push({ at: at(PHRASES_AT + 7.83 - 0.15), kind: 'retime', accents: phrases.filter(accent => accent.at >= at(PHRASES_AT + 7.5)) })
    }
    else {
      speech.push({ at: at(PHRASES_AT), kind: 'speak', accents: phrases, until: at(PHRASES_AT + PHRASES_SECONDS) })
    }
    if (options.speech === 'retimed') {
      // While the second phrase's first beat prepares, the line is rephrased: its stresses move, one goes and one comes.
      speech.push({ at: at(PHRASES_AT + 3.55), kind: 'retime', accents: [stress(3.86, 0.62), stress(4.62, 0.92), stress(5.55, 0.6), stress(6.21, 0.65), ...phrases.filter(accent => accent.at >= at(PHRASES_AT + 7.5))] })
    }
    if (options.speech === 'interrupted') {
      // Stopped while the beat for the second phrase's second stress prepares.
      speech.push({ at: at(PHRASES_AT + 4.6), kind: 'stop-speech' })
    }
    return [...walk, ...speech, { at: at(28.3), kind: 'nod' }]
  }
  if (options.scene === 'bow') {
    // A bow at rest, and a goal that arrives during it and waits for it to end.
    return [{ at: at(1), kind: 'bow' }, { at: at(1.6), kind: 'goal', x: 3, urgency: 0.5 }]
  }
  if (options.scene === 'idle') {
    // A long rest with the odd look, touch, nod and bow, to show holds, rest changes and repetition.
    const viewer: Vec3 = [0, 1.5, 8]
    return [
      { at: at(10), kind: 'look', target: [3, 1.5, 4], until: at(13) },
      { at: at(18), kind: 'look', target: viewer, until: at(24) },
      { at: at(25), kind: 'touch', region: 'head' },
      { at: at(40), kind: 'look', target: [3, 1.4, -4], until: at(42) },
      { at: at(50), kind: 'nod' },
      { at: at(60), kind: 'touch', region: 'left' },
      { at: at(70), kind: 'bow' },
      { at: at(80), kind: 'wave', target: viewer },
    ]
  }
  const list: LibraryTrialCue[] = [{ at: at(options.goalAt), kind: 'goal', x: options.distance, urgency: options.urgency }]
  if (options.waveSide !== 'none')
    list.push({ at: at(options.waveAt), kind: 'wave', target: [options.distance * 0.75, 1.5, options.waveSide === 'right' ? 3 : -3] })
  return list
}

/** Where the scene asks her to end: at its last goal, or where she started when it sets none. */
function lastGoal(list: readonly LibraryTrialCue[]): number {
  return [...list].reverse().find(cue => cue.kind === 'goal')?.x ?? 0
}

function trialOf(library: MotionLibrary, options: TrialOptions, list: LibraryTrialCue[]) {
  return createLibraryTrial({ library, seed: options.seed, start: { x: 0, z: 0, yaw: Math.PI / 2, restPhase: options.restPhase - WARMUP_SECONDS }, cues: list, style: options.style, speechLeadLimit: SPEECH_LEAD_LIMIT })
}

interface Strike { index: number, time: number, foot: Foot }

/** Each heel landing of the scene, by scene frame index and time: the support events a reversal is aligned to. */
function heelStrikes(frames: readonly { time: number, pose: LibraryTrialFrame['pose'] }[]): Strike[] {
  const strikes: Strike[] = []
  const seen: Record<Foot, number | null> = { left: null, right: null }
  frames.forEach((frame, index) => {
    for (const foot of ['left', 'right'] as const) {
      const contact = frame.pose.contacts[foot]
      if (contact && contact.id !== seen[foot] && contact.pivot === 'heel')
        strikes.push({ index, time: frame.time, foot })
      seen[foot] = contact?.id ?? seen[foot]
    }
  })
  return strikes
}

/**
 * A cue time that the trial delivers on scene frame `index`: a cue lands on the update whose time span holds it, so
 * the middle of that span is safe from float rounding.
 */
function cueTimeOf(index: number): number {
  return (WARMUP_SECONDS * HZ + index + 0.5) / HZ
}

type Reversal = { cue: LibraryTrialCue, index: number, strike: Strike | null } | null

/**
 * The reversal cue: at its time, or one update before or after the first heel strike of the named foot from then on,
 * found by playing the scene without it.
 */
function reversalCue(library: MotionLibrary, options: TrialOptions): Reversal {
  const reverse = options.reverse
  if (!reverse)
    return null
  const frameCount = Math.round(options.seconds * HZ)
  const cue = (index: number): LibraryTrialCue => {
    if (index < 0 || index >= frameCount)
      throw new TrialUsageError(`the reversal falls outside the ${options.seconds} s scene`)
    return { at: cueTimeOf(index), kind: 'goal', x: reverse.to, urgency: options.urgency }
  }
  // Scene frame n ends at (n + 1) / HZ seconds.
  if (reverse.strike === 'none') {
    const index = Math.max(0, Math.ceil(reverse.at * HZ - 1e-9) - 1)
    return { cue: cue(index), index, strike: null }
  }
  const trial = trialOf(library, options, cues(options))
  for (let index = 0; index < WARMUP_SECONDS * HZ; index++)
    trial.step(1 / HZ)
  const frames = Array.from({ length: frameCount }, () => {
    const frame = trial.step(1 / HZ)
    return { time: frame.time - WARMUP_SECONDS, pose: frame.pose }
  })
  const strike = heelStrikes(frames).find(candidate => candidate.foot === reverse.strike && candidate.time >= reverse.at)
  if (!strike)
    throw new TrialUsageError(`no ${reverse.strike} heel strike after ${reverse.at} s in the scene`)
  const index = strike.index + (reverse.update === 'before' ? -1 : 1)
  return { cue: cue(index), index, strike }
}

interface BodyRun {
  body: TrialBody
  measure: ReturnType<typeof createContactMeasure>
  solver: ReturnType<typeof createRigSolver>
  digest: ReturnType<typeof createHash>
  rootX: number
  /** The final body on every scene frame, for reading the step after a reversal. */
  frames: SupportFrame[]
}

/** Walks every body through the same director and performer frames and measures each after its own frame. */
/** The run's final body on this frame, in leg lengths. */
function supportFrame(run: BodyRun): SupportFrame {
  const legLength = run.body.rig.legLength
  const scale = (point: Vec3): Vec3 => [point[0] / legLength, point[1] / legLength, point[2] / legLength]
  const hips = run.body.joint('hips')
  if (!hips)
    throw new Error('the trial body has no hips')
  return {
    root: scale(hips),
    ankles: { left: scale(run.body.ankle('left').position), right: scale(run.body.ankle('right').position) },
    support: run.measure.support(),
  }
}

async function runOnce(options: TrialOptions, reversal: Reversal, onFrame?: (frame: LibraryTrialFrame, runs: BodyRun[], index: number) => Promise<void>) {
  const library = await loadMotionLibrary()
  const bodies: TrialBody[] = []
  if (options.mmd)
    bodies.push(await loadMMDBody(options.mmd))
  if (options.vrm)
    bodies.push(await loadVRMBody(options.vrm))
  const runs: BodyRun[] = bodies.map(body => ({ body, measure: createContactMeasure(body), solver: createRigSolver(body.rig), digest: createHash('sha256'), rootX: 0, frames: [] }))
  const trial = trialOf(library, options, reversal ? [...cues(options), reversal.cue] : cues(options))
  const waveCues = cues(options).flatMap(cue => cue.kind === 'wave' ? [cue] : [])
  const reverseAt = reversal ? reversal.index : null
  const events: LibraryTrialFrame['events'] = []
  const choices: { index: number, time: number, chosen: string, phase: number }[] = []
  const poses: { time: number, pose: LibraryTrialFrame['pose'] }[] = []
  // The scene frame on which the director first walks toward the reversed goal.
  let delivered: number | null = null
  let cueRootX: number | null = null
  let overrun = 0
  const timeline: { time: number, travel: string, act: string | null, gazeDeg: number, headDeg: number }[] = []
  const attentionFrames: { time: number, attention: LibraryTrialFrame['attention'], root: Vec3, contacts: string }[] = []
  const speechFrames: SpeechFrame[] = []
  // Hair and cloth settle while she rests before the scene starts; the warm-up is neither measured nor drawn.
  for (let index = 0; index < WARMUP_SECONDS * HZ; index++) {
    const frame = trial.step(1 / HZ)
    for (const run of runs)
      run.body.step(run.solver.solve(frame.pose, 1 / HZ).pose, 1 / HZ)
  }
  const frames = Math.round(options.seconds * HZ)
  let last: LibraryTrialFrame | null = null
  for (let index = 0; index < frames; index++) {
    const stepped = trial.step(1 / HZ)
    const frame = { ...stepped, time: stepped.time - WARMUP_SECONDS }
    last = frame
    poses.push({ time: frame.time, pose: frame.pose })
    for (const event of frame.events) {
      if (event.kind === 'travel-choice')
        choices.push({ index, time: event.time - WARMUP_SECONDS, chosen: event.chosen, phase: event.phase })
    }
    if (options.reverse && delivered === null && frame.directed.goalX === options.reverse.to)
      delivered = index
    if (reverseAt !== null && index >= reverseAt) {
      cueRootX ??= frame.pose.root[0]
      overrun = Math.max(overrun, Math.sign(options.distance) * (frame.pose.root[0] - cueRootX))
    }
    events.push(...frame.events.map(event => ({ ...event, time: event.time - WARMUP_SECONDS })))
    if (index % (HZ / 10) === 0)
      timeline.push({ time: Number(frame.time.toFixed(3)), travel: frame.travel.id, act: frame.act?.id ?? null, gazeDeg: degrees(frame.attention.head.yaw + frame.attention.eyes.yaw), headDeg: degrees(frame.attention.head.yaw) })
    attentionFrames.push({ time: frame.time, attention: frame.attention, root: frame.pose.root, contacts: contactKey(frame.pose) })
    if (options.speech !== 'none')
      speechFrames.push({ time: frame.time, act: frame.act, rotations: frame.pose.rotations, lead: frame.speechLead, speaking: frame.speaking })
    // While a wave plays, the person it greets: the target of the latest wave cue.
    const viewer = frame.act?.id.startsWith('wave') ? [...waveCues].reverse().find(cue => cue.at <= frame.time + WARMUP_SECONDS)?.target ?? null : null
    for (const run of runs) {
      const { pose, report } = run.solver.solve(frame.pose, 1 / HZ)
      run.body.step(pose, 1 / HZ)
      run.measure.observe(frame.time, 1 / HZ, frame.pose, pose, report, frame.travel.id, frame.act !== null && frame.act.weight > 0.5, viewer)
      run.digest.update(run.body.digest())
      run.rootX = pose.hips[0] / run.body.rig.legLength
      if (reverseAt !== null)
        run.frames.push(supportFrame(run))
    }
    await onFrame?.(frame, runs, index)
  }
  const sceneCues = reversal ? [...cues(options), reversal.cue] : cues(options)
  const target = lastGoal(sceneCues)
  const afterCue = reverseAt === null ? [] : choices.filter(choice => choice.index >= reverseAt)
  // The next free step after the cue: the first frame on which a foot planted at the cue leaves the ground. A brake or
  // a pivot must be chosen before then, or that step carries her on toward the discarded goal.
  const planted = reverseAt === null ? [] : (['left', 'right'] as const).filter(foot => poses[reverseAt]?.pose.contacts[foot])
  const freeStep = reverseAt === null ? -1 : poses.findIndex((entry, index) => index > reverseAt && planted.some(foot => !entry.pose.contacts[foot]))
  // The discarded goal lies along x from where she was on the cue frame.
  const discarded = lastGoal(cues(options))
  const readings = reverseAt === null || cueRootX === null
    ? []
    : runs.map(run => ({ format: run.body.format, ...readReversal(run.frames, reverseAt, [Math.sign(discarded - cueRootX!) || 1, 0], 1 / HZ) }))
  const summary = {
    reversal: reversal && reverseAt !== null
      ? {
          // Scene frame indices: the update the cue was meant for and the one the director received it on.
          frame: reverseAt,
          delivered,
          time: Number(poses[reverseAt]!.time.toFixed(4)),
          strike: reversal.strike && { ...reversal.strike, time: Number(reversal.strike.time.toFixed(4)) },
          update: options.reverse!.strike === 'none' ? null : options.reverse!.update,
          choices: afterCue.slice(0, 4).map(choice => ({ frame: choice.index, time: Number(choice.time.toFixed(4)), chosen: choice.chosen, phase: Number(choice.phase.toFixed(4)) })),
          freeStep: freeStep < 0 ? null : freeStep,
          // What each final body does with the first free step after the cue, read from its feet and root.
          bodies: readings,
          strideTowardOldGoal: readings.some(strideTowardOldGoal),
          overrun: Number(overrun.toFixed(4)),
        }
      : null,
    supports: heelStrikes(poses),
    selection: events.map((event) => {
      if (event.kind === 'travel-choice') {
        const ranked = event.candidates.filter(candidate => candidate.rejected === undefined).sort((a, b) => a.cost - b.cost).slice(0, 3)
        const rejected = event.candidates.filter(candidate => candidate.rejected && candidate.rejected !== 'role').map(candidate => `${candidate.id}:${candidate.rejected}`)
        return { time: Number(event.time.toFixed(3)), kind: event.kind, from: event.from, chosen: event.chosen, warp: Number(event.warp.toFixed(4)), steer: Number(event.steer.toFixed(4)), ranked: ranked.map(candidate => ({ id: candidate.id, cost: Number(candidate.cost.toFixed(4)) })), rejected }
      }
      if (event.kind === 'act-choice')
        return { time: Number(event.time.toFixed(3)), kind: event.kind, request: event.request, chosen: event.chosen, delay: event.delay, candidates: event.candidates.map(candidate => ({ id: candidate.id, cost: Number(candidate.cost.toFixed(4)), rejected: candidate.rejected ?? null })) }
      return { ...event, time: Number(event.time.toFixed(3)) }
    }),
    finalRootX: last ? Number(last.pose.root[0].toFixed(4)) : null,
    speech: options.speech === 'none' ? null : summarizeSpeech(options.speech, library, speechFrames, events, sceneCues),
    attention: summarizeAttention(sceneCues, attentionFrames, control(library, options, sceneCues)),
    timeline,
    bodies: runs.map(run => ({
      format: run.body.format,
      asset: run.body.assetSha256.slice(0, 12),
      legLength: Number(run.body.rig.legLength.toFixed(4)),
      missingOptional: ['upperChest', 'leftShoulder', 'rightShoulder', 'leftToes', 'rightToes', 'neck'].filter(bone => !run.body.rig.bones.includes(bone as never)),
      arrivalError: Number(Math.abs(run.rootX - target).toFixed(4)),
      armHang: run.body.rig.arms && { calibratedDeg: degrees(run.body.rig.arms.hang), clearDeg: degrees(run.body.rig.arms.clear), libraryDeg: degrees(LIBRARY_ARM_HANG) },
      ...run.measure.result(),
      digest: run.digest.digest('hex'),
    })),
  }
  for (const run of runs)
    run.body.dispose()
  return summary
}

interface SpeechFrame {
  time: number
  act: LibraryTrialFrame['act']
  rotations: LibraryTrialFrame['pose']['rotations']
  lead: number | null
  speaking: boolean
}

/**
 * Speech in a trial: the opening lead-in, and for each beat its stress, the moment its stroke played (its clock crossing
 * the track's stress), the offset between them, and when the hips, the ribs and the hand began their part, each as
 * milliseconds before the stroke: the first frame at which the bone had turned 30% of the way to its largest turn of the
 * beat. A beat carries its weight when the hips start first, the ribs next and the hand last; that is judged only for
 * beats with their whole preparation from a hand at rest, because a hand still returning from the last beat on its side
 * is already moving. Event accents are trial seconds and are moved to scene seconds here.
 */
function summarizeSpeech(variant: Speech, library: MotionLibrary, frames: readonly SpeechFrame[], events: LibraryTrialFrame['events'], cues: readonly LibraryTrialCue[]) {
  const leadFrame = frames.find(frame => frame.lead !== null)
  const onset = frames.find(frame => frame.speaking)
  const stop = cues.find(cue => cue.kind === 'stop-speech')
  const round = (value: number) => Number(value.toFixed(4))
  const turn = (a: readonly number[] | undefined, b: readonly number[] | undefined) => {
    const p = a ?? [0, 0, 0, 1]
    const q = b ?? [0, 0, 0, 1]
    return 2 * Math.acos(Math.min(1, Math.abs(p[0]! * q[0]! + p[1]! * q[1]! + p[2]! * q[2]! + p[3]! * q[3]!)))
  }
  const scene = (time: number) => time - WARMUP_SECONDS
  const choices = events.flatMap(event => event.kind === 'beat-choice' ? [event] : [])
  const hands = (id: string) => id === 'beat-offer' ? ['left', 'right'] : [id.endsWith('left') ? 'left' : 'right']
  const beats = choices.map((event, index) => {
    // A stress that moves while its beat prepares carries the beat with it; the stroke answers to where it moved.
    let accent = event.accent
    for (const other of events) {
      if (other.kind === 'beat-retimed' && other.time >= event.time && other.from === accent)
        accent = other.accent
    }
    const track = library.tracks.get(event.chosen)!
    const strokeAt = track.accents![0]!
    const begin = frames.findIndex(frame => frame.time >= event.time - 1e-6)
    let stroke: number | null = null
    for (let i = Math.max(1, begin); i < frames.length; i++) {
      const act = frames[i]!.act
      const before = frames[i - 1]!.act
      if (act?.id !== event.chosen || act.time < strokeAt)
        continue
      const prior = before?.id === event.chosen ? before.time : null
      stroke = prior === null || prior >= strokeAt ? frames[i]!.time : frames[i - 1]!.time + (strokeAt - prior) / (act.time - prior) * (frames[i]!.time - frames[i - 1]!.time)
      break
    }
    const side = event.chosen.endsWith('left') ? 'left' : 'right'
    const lead = (bone: keyof SpeechFrame['rotations']) => {
      if (stroke === null || begin < 1)
        return null
      const base = frames[begin - 1]!.rotations[bone]
      const window = frames.filter(frame => frame.time >= frames[begin]!.time && frame.time <= stroke! + 0.1)
      const turns = window.map(frame => turn(base, frame.rotations[bone]))
      const peak = Math.max(...turns)
      const first = window[turns.findIndex(value => value >= 0.3 * peak)]
      return first ? Math.round((stroke - first.time) * 1000) : null
    }
    const hips = lead('hips')
    const ribs = lead('chest')
    const hand = lead(`${side}LowerArm`)
    const ordered = hips !== null && ribs !== null && hand !== null && hips > ribs && ribs > hand
    const previous = choices.slice(0, index).reverse().find(other => hands(other.chosen).some(name => hands(event.chosen).includes(name)))
    const fresh = event.skipped === 0 && (!previous || event.time - scene(previous.accent) >= BEAT_REST_SECONDS)
    return {
      accent: round(scene(event.accent)),
      strength: event.strength,
      chosen: event.chosen,
      skipped: round(event.skipped),
      stroke: stroke === null ? null : round(stroke),
      retimedTo: accent === event.accent ? null : round(scene(accent)),
      offset: stroke === null ? null : round(stroke - scene(accent)),
      hipsLeadMs: hips,
      ribsLeadMs: ribs,
      handLeadMs: hand,
      fresh,
      withdrawn: stroke === null && events.some(other => other.kind === 'beat-dropped' && other.accent === event.accent && other.time >= event.time),
      order: ordered ? 'hips, ribs, hand' : 'out of order',
    }
  })
  return {
    variant,
    lead: leadFrame ? round(leadFrame.lead!) : null,
    onset: onset ? round(onset.time) : null,
    beats,
    retimed: events.flatMap(event => event.kind === 'beat-retimed' ? [{ time: round(event.time), from: round(scene(event.from)), accent: round(scene(event.accent)), tempo: round(event.tempo) }] : []),
    dropped: events.flatMap(event => event.kind === 'beat-dropped' ? [{ time: round(event.time), accent: round(scene(event.accent)), reason: event.reason }] : []),
    afterStop: stop ? events.filter(event => event.kind === 'beat-choice' && event.time > stop.at - WARMUP_SECONDS).length : 0,
  }
}

function degrees(radians: number): number {
  return Number((radians * 180 / Math.PI).toFixed(2))
}

function contactKey(pose: LibraryTrialFrame['pose']): string {
  return (['left', 'right'] as const).map(foot => pose.contacts[foot] ? `${pose.contacts[foot]!.pivot}${pose.contacts[foot]!.id}` : '-').join('/')
}

/** The same scene through the performer alone, without its look cues: what her route and footing would have been. */
function control(library: MotionLibrary, options: TrialOptions, list: readonly LibraryTrialCue[]): { root: Vec3, contacts: string }[] | null {
  if (!list.some(cue => cue.kind === 'look'))
    return null
  const trial = createLibraryTrial({ library, seed: options.seed, start: { x: 0, z: 0, yaw: Math.PI / 2, restPhase: options.restPhase - WARMUP_SECONDS }, cues: list.filter(cue => cue.kind !== 'look'), style: options.style })
  for (let index = 0; index < WARMUP_SECONDS * HZ; index++)
    trial.step(1 / HZ)
  return Array.from({ length: Math.round(options.seconds * HZ) }, () => {
    const frame = trial.step(1 / HZ)
    return { root: frame.pose.root, contacts: contactKey(frame.pose) }
  })
}

/**
 * For each look cue: when the eyes and then the head first turned 5 degrees toward it, the largest gaze toward it and
 * the angle it asked for, all from her heading; and, against the scene without its looks, how far the hips' route and
 * which feet were planted changed.
 */
function summarizeAttention(list: readonly LibraryTrialCue[], frames: { time: number, attention: LibraryTrialFrame['attention'], root: Vec3, contacts: string }[], without: { root: Vec3, contacts: string }[] | null) {
  const looks = list.flatMap(cue => cue.kind === 'look' ? [cue] : []).map((cue) => {
    const start = cue.at - WARMUP_SECONDS
    const end = cue.until - WARMUP_SECONDS
    const span = frames.filter(frame => frame.time >= start && frame.time <= end)
    const sign = Math.sign(span.reduce((sum, frame) => sum + frame.attention.eyes.yaw + frame.attention.head.yaw, 0)) || 1
    const onset = (pick: (frame: typeof frames[number]) => number) => {
      const base = pick(span[0] ?? frames[0]!)
      const hit = span.find(frame => sign * (pick(frame) - base) > 5 * Math.PI / 180)
      return hit ? Number((hit.time - start).toFixed(3)) : null
    }
    const gaze = span.map(frame => sign * (frame.attention.eyes.yaw + frame.attention.head.yaw))
    return {
      at: Number(start.toFixed(3)),
      until: Number(end.toFixed(3)),
      eyesOnset: onset(frame => frame.attention.eyes.yaw),
      headOnset: onset(frame => frame.attention.head.yaw),
      peakGazeDeg: degrees(Math.max(0, ...gaze)),
      peakHeadDeg: degrees(Math.max(0, ...span.map(frame => sign * frame.attention.head.yaw))),
      returnedForStep: span.some(frame => frame.attention.returning),
    }
  })
  let routeDeviation = 0
  let footingChanges = 0
  if (without) {
    frames.forEach((frame, index) => {
      const other = without[index]
      if (!other)
        return
      routeDeviation = Math.max(routeDeviation, Math.hypot(frame.root[0] - other.root[0], frame.root[1] - other.root[1], frame.root[2] - other.root[2]))
      if (frame.contacts !== other.contacts)
        footingChanges += 1
    })
  }
  return { looks, routeDeviation: without ? routeDeviation : null, footingChanges: without ? footingChanges : null }
}

function smoothFollow(previous: number | null, value: number): number {
  return previous === null ? value : previous + (value - previous) * 0.08
}

export async function trialMotion3d(args: string[], context: Motion3dCliContext): Promise<number> {
  let options: TrialOptions
  try {
    options = parse(args, context.cwd)
  }
  catch (error) {
    console.error(errorMessageFrom(error) ?? 'usage error')
    return 2
  }
  // Schedule the reversal before anything runs, so a cue outside the scene is a usage error.
  let reversal: Reversal
  try {
    reversal = reversalCue(await loadMotionLibrary(), options)
  }
  catch (error) {
    if (!(error instanceof TrialUsageError))
      throw error
    console.error(error.message)
    return 2
  }
  await mkdir(options.out, { recursive: true })

  let encoder: ReturnType<typeof spawn> | null = null
  let render: ((frame: LibraryTrialFrame, runs: BodyRun[], index: number) => Promise<void>) | undefined
  if (options.video) {
    const ffmpeg = findOnPath('ffmpeg', process.env.PATH, isExecutableFile)
    if (!ffmpeg) {
      console.error('lab:motion3d trial: --video encodes through a system ffmpeg and none is on PATH')
      return 2
    }
    const out = join(options.out, 'trial.mp4')
    const codec = chooseClipCodec(out, execFileSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' }))
    if (!codec) {
      console.error(`lab:motion3d trial: ${ffmpeg} has no H.264 encoder`)
      return 2
    }
    const views: { name: string, camera: ViewCamera }[] = [
      { name: 'three-quarter', camera: cameraToward([0.75, 0, 0.661]) },
      { name: 'profile', camera: VIEW_CAMERAS.front },
    ]
    const centres = new Map<string, number | null>()
    render = async (frame, runs, index) => {
      if (index % (HZ / VIDEO_HZ) !== 0)
        return
      if (!encoder) {
        const width = PANEL.width * views.length * runs.length
        encoder = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${width}x${PANEL.height + HEADER}`, '-r', String(VIDEO_HZ), '-i', '-', ...codec.args, out], { stdio: ['pipe', 'inherit', 'inherit'] })
      }
      const width = PANEL.width * views.length * runs.length
      const height = PANEL.height + HEADER
      const image = new Uint8Array(width * height * 3).fill(255)
      runs.forEach((run, bodyIndex) => {
        const { vertices, triangles } = run.body.mesh()
        const floor = floorTiles(run.body.rig.legLength)
        const merged = new Float32Array(vertices.length + floor.vertices.length)
        merged.set(vertices)
        merged.set(floor.vertices, vertices.length)
        const base = vertices.length / 3
        const allTriangles = new Uint32Array(triangles.length + floor.triangles.length)
        allTriangles.set(triangles)
        allTriangles.set(floor.triangles.map(value => value + base), triangles.length)
        const framing = framingFor(run.body.bind, PANEL.width, PANEL.height)
        views.forEach((view, viewIndex) => {
          const hips = run.rootX * run.body.rig.legLength
          const across = view.camera.across[0] * hips
          const key = `${bodyIndex}:${viewIndex}`
          const centre = smoothFollow(centres.get(key) ?? null, across)
          centres.set(key, centre)
          const panel = rasterize(merged, allTriangles, view.camera, framing, centre)
          const left = (bodyIndex * views.length + viewIndex) * PANEL.width
          for (let y = 0; y < PANEL.height; y++)
            image.set(panel.subarray(y * PANEL.width * 3, (y + 1) * PANEL.width * 3), ((y + HEADER) * width + left) * 3)
          drawText(image, width, height, left + 6, 4, `${run.body.format} ${view.name}`, 2)
        })
      })
      drawText(image, width, height, 6, 4 + (GLYPH_HEIGHT + 2) * 2, `t ${frame.time.toFixed(2)}s  ${frame.travel.id}${frame.act ? `  ${frame.act.id} ${frame.act.weight.toFixed(2)}` : ''}${frame.attention.looking ? '  looking' : ''}`, 2)
      drawText(image, width, height, 6, 4 + (GLYPH_HEIGHT + 2) * 4, 'QA renderer: posed mesh only, flat grey. Ground posts every 0.5 leg lengths.', 2)
      if (!encoder!.stdin!.write(image))
        await once(encoder!.stdin!, 'drain')
    }
  }

  const summary = await runOnce(options, reversal, render)
  if (encoder) {
    const finished = once(encoder as ReturnType<typeof spawn>, 'exit')
    ;(encoder as ReturnType<typeof spawn>).stdin!.end()
    const [code] = await finished
    if (code !== 0) {
      console.error(`lab:motion3d trial: ffmpeg exited ${code}`)
      return 1
    }
  }
  let replay: { identical: boolean, digests: string[] } | null = null
  if (options.repeat) {
    const again = await runOnce(options, reversal)
    const digests = again.bodies.map(body => body.digest)
    replay = {
      identical: JSON.stringify(again.selection) === JSON.stringify(summary.selection) && again.bodies.every((body, index) => body.digest === summary.bodies[index]!.digest),
      digests,
    }
  }
  const checks = [
    ...summary.bodies.flatMap(body => [
      { name: `${body.format} contact drift`, value: body.contact.maxDrift, limit: CONTACT_LIMIT },
      { name: `${body.format} contact height`, value: body.contact.maxHeight, limit: CONTACT_LIMIT },
      { name: `${body.format} reach error`, value: body.maxReachError, limit: REACH_LIMIT },
      { name: `${body.format} root speed`, value: body.root.maxSpeed, limit: MAX_ROOT_SPEED },
      { name: `${body.format} arrival error`, value: body.arrivalError, limit: ARRIVE_TOLERANCE },
      // A raised forearm and hand stay outside the head's silhouette, front on and in profile; leg lengths of margin.
      ...(body.acting.frames > 0
        ? [
            { name: `${body.format} forearm inside head front on`, value: Math.max(0, -body.acting.frontMargin), limit: 0 },
            { name: `${body.format} forearm inside head in profile`, value: Math.max(0, -body.acting.profileMargin), limit: 0 },
          ]
        : []),
      // The person she waves to sees her face: the waving forearm and hand stay outside it along their line of sight.
      ...(body.viewer.frames > 0 ? [{ name: `${body.format} waving hand over the face seen by the person waved to`, value: Math.max(0, -body.viewer.faceMargin), limit: 0 }] : []),
    ]),
    ...(summary.attention.routeDeviation !== null
      ? [
          { name: 'route changed by a glance', value: summary.attention.routeDeviation, limit: 1e-9 },
          { name: 'footing changed by a glance', value: summary.attention.footingChanges ?? 0, limit: 0 },
          { name: 'head turned before the eyes', value: summary.attention.looks.filter(look => look.eyesOnset === null || (look.headOnset !== null && look.headOnset <= look.eyesOnset)).length, limit: 0 },
        ]
      : []),
    ...(summary.speech
      ? [
          { name: 'speech lead-in over the limit', value: Math.max(0, (summary.speech.lead ?? 0) - SPEECH_LEAD_LIMIT), limit: 1e-9 },
          { name: 'beat stroke off its stress', value: Math.max(0, ...summary.speech.beats.map(beat => beat.withdrawn ? 0 : Math.abs(beat.offset ?? Infinity))), limit: 1 / HZ },
          { name: 'beat from rest whose hand leads the hips or ribs', value: summary.speech.beats.filter(beat => beat.fresh && !beat.withdrawn && beat.order !== 'hips, ribs, hand').length, limit: 0 },
          { name: 'beat after speech stopped', value: summary.speech.afterStop, limit: 0 },
        ]
      : []),
    ...(summary.reversal
      ? [
          ...summary.reversal.bodies.map(reading => ({ name: `${reading.format} stride toward the discarded goal`, value: strideTowardOldGoal(reading) ? 1 : 0, limit: 0 })),
          { name: 'reversal delivered off its update', value: summary.reversal.delivered === null ? 1 : Math.abs(summary.reversal.delivered - summary.reversal.frame), limit: 0 },
        ]
      : []),
  ].map(check => ({ ...check, value: Number(check.value.toFixed(4)), pass: check.value <= check.limit }))
  const document = {
    kind: 'motion3d-library-trial',
    version: 4,
    scene: { name: options.scene, speech: options.speech, style: options.style, seed: options.seed, distance: options.distance, urgency: options.urgency, restPhase: options.restPhase, goalAt: options.goalAt, waveAt: options.waveAt, waveSide: options.waveSide, seconds: options.seconds, reverse: options.reverse, hz: HZ },
    ...summary,
    checks,
    replay,
  }
  await writeFile(join(options.out, 'summary.json'), `${JSON.stringify(document, null, 2)}\n`)
  for (const body of document.bodies)
    console.info(`${body.format}: leg ${body.legLength}, contact max drift ${body.contact.maxDrift.toFixed(4)} L (p95 ${body.contact.p95Drift.toFixed(4)}), max height ${body.contact.maxHeight.toFixed(4)} L, reach error ${body.maxReachError.toFixed(4)} L, anchor correction ${body.maxAnchorCorrection.toFixed(4)} L, root speed ${body.root.maxSpeed.toFixed(3)} L/s (largest step ${body.root.maxVelocityStep.toFixed(3)} L/s), hips drop ${body.maxHipsDrop.toFixed(4)} L, arrival error ${body.arrivalError} L, act frames ${body.wave.frames} (travelling ${body.wave.travelling}, grounded ${body.wave.grounded}), forearm margin front ${body.acting.frontMargin.toFixed(3)} profile ${body.acting.profileMargin.toFixed(3)} L, face from the waved-to ${body.viewer.frames ? body.viewer.faceMargin.toFixed(3) : 'n/a'} L, rest hang ${body.restArms.meanDeg.left.toFixed(1)}/${body.restArms.meanDeg.right.toFixed(1)} deg`)
  for (const look of document.attention.looks)
    console.info(`look at ${look.at}s: eyes +${look.eyesOnset}s, head +${look.headOnset}s, peak gaze ${look.peakGazeDeg} deg (head ${look.peakHeadDeg})${look.returnedForStep ? ', returned before a step' : ''}`)
  console.info(`choices: ${document.selection.map(event => 'chosen' in event ? event.chosen : event.kind).join(' ')}`)
  if (document.speech) {
    console.info(`speech ${document.speech.variant}: lead-in ${document.speech.lead === null ? 'none' : `${(document.speech.lead * 1000).toFixed(0)} ms`}, first sound at ${document.speech.onset} s`)
    for (const beat of document.speech.beats)
      console.info(beat.withdrawn ? `  beat ${beat.chosen} for ${beat.accent} s withdrawn before its stroke` : `  beat ${beat.chosen} for ${beat.accent} s${beat.retimedTo === null ? '' : ` moved to ${beat.retimedTo} s`} (strength ${beat.strength}): stroke ${beat.stroke} s, offset ${beat.offset === null ? 'none' : `${(beat.offset * 1000).toFixed(1)} ms`}, hips ${beat.hipsLeadMs} ms, ribs ${beat.ribsLeadMs} ms, hand ${beat.handLeadMs} ms before it${beat.skipped ? `, ${(beat.skipped * 1000).toFixed(0)} ms of preparation left out` : ''}${beat.fresh ? '' : ', hand already moving'}`)
    for (const event of [...document.speech.retimed, ...document.speech.dropped])
      console.info(`  ${'reason' in event ? `dropped (${event.reason})` : `retimed from ${event.from} s`} for ${event.accent} s at ${event.time} s`)
  }
  if (document.reversal) {
    console.info(`reversal on frame ${document.reversal.frame} (${document.reversal.time} s), delivered on frame ${document.reversal.delivered}${document.reversal.strike ? `, ${document.reversal.update} the ${document.reversal.strike.foot} heel strike on frame ${document.reversal.strike.index} (${document.reversal.strike.time} s)` : ''}: ${document.reversal.choices.map(choice => `${choice.chosen}@${choice.frame}`).join(' ')}, free step lifts on frame ${document.reversal.freeStep}, overrun ${document.reversal.overrun} L`)
    for (const reading of document.reversal.bodies)
      console.info(`${reading.format} first free step: ${reading.outcome}, ${reading.free} foot lifts on frame ${reading.lift} and lands on frame ${reading.landing} over the ${reading.support} ${reading.supportPivot}, travels ${reading.freeTravel?.toFixed(3)} L and lands ${reading.landingLead?.toFixed(3)} L ahead; root ${reading.speedAtCue.toFixed(3)} L/s at the cue, ${reading.speedAtLanding?.toFixed(3)} at landing, checked on frame ${reading.checked}, next lift ${reading.nextLift}, heads to the new goal on frame ${reading.heading}`)
  }
  const failed = checks.filter(check => !check.pass)
  console.info(failed.length ? `FAIL: ${failed.map(check => `${check.name} ${check.value} > ${check.limit}`).join(', ')}` : `checks: all ${checks.length} pass`)
  if (replay)
    console.info(`replay: ${replay.identical ? 'IDENTICAL' : 'DIFFERENT'}`)
  console.info(`wrote ${join(options.out, 'summary.json')}${options.video ? ` and ${join(options.out, 'trial.mp4')}` : ''}`)
  return (replay && !replay.identical) || failed.length ? 1 : 0
}

/**
 * Short posts behind her line every half leg length: the views look level, so a floor would be drawn edge on, and the
 * posts show a sliding foot against the ground instead.
 */
function floorTiles(legLength: number): { vertices: Float32Array, triangles: Uint32Array } {
  const step = 0.5 * legLength
  const vertices: number[] = []
  const triangles: number[] = []
  const height = 0.06 * legLength
  const half = 0.012 * legLength
  for (let i = -6; i < 24; i++) {
    const x = i * step
    for (const z of [-0.8 * legLength]) {
      // A thin box, so both level views see a face of it.
      const base = vertices.length / 3
      for (const [dx, dz] of [[-half, -half], [half, -half], [half, half], [-half, half]] as const)
        vertices.push(x + dx, 0, z + dz, x + dx, height, z + dz)
      for (let side = 0; side < 4; side++) {
        const a = base + side * 2
        const b = base + ((side + 1) % 4) * 2
        triangles.push(a, b, b + 1, a, b + 1, a + 1)
      }
    }
  }
  return { vertices: new Float32Array(vertices), triangles: new Uint32Array(triangles) }
}
