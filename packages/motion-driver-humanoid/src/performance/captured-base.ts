import type { CapturedChannel, CapturedLibrary } from '../captured/library'
import type { GaitStyle } from '../locomotion'
import type { BodyPerformanceInput, BodyRigTraits } from './contracts'

import { CAPTURED_CHANNELS } from '../captured/library'
import { minJerk } from '../dynamics'
import { deriveSeed } from '../noise'
import { createRandomStream } from '../random'
import { DEFAULT_ARM_REST_POSE } from './arms'
import { ARM_START, BODY_CHANNELS, SIDES } from './channels'

const COUNT = CAPTURED_CHANNELS.length
const captured = (channel: CapturedChannel) => CAPTURED_CHANNELS.indexOf(channel)
const PELVIS_SIDE = captured('pelvisSide')
const ARM_JOINTS = ['ClavElev', 'ClavProt', 'Flex', 'Abduct', 'Twist', 'Elbow', 'Pron', 'Wflex', 'Wdev'] as const
const ARM_REST = [DEFAULT_ARM_REST_POSE.clavElev, DEFAULT_ARM_REST_POSE.clavProt, DEFAULT_ARM_REST_POSE.flex, 0, DEFAULT_ARM_REST_POSE.twist, DEFAULT_ARM_REST_POSE.elbow, DEFAULT_ARM_REST_POSE.pron, DEFAULT_ARM_REST_POSE.wflex, DEFAULT_ARM_REST_POSE.wdev] as const
/**
 * Seconds one idle span cross-fades into the next, and the least a span plays before it does. Between two stands on
 * different feet the fade is her weight shift, which takes a person one to two seconds.
 */
const IDLE_FADE = 1.5
const IDLE_SPAN = 5
/** How far each idle span's playback rate strays from the capture's, so no two passes of a clip run alike. */
const IDLE_RATE = 0.08
/** A stand whose mean `pelvisSide` is within this of the middle counts as on both feet. */
const SIDE_CENTRE = 0.08
/**
 * The chance that the next span is a stand on another foot, at a shift rate of 1. A span plays 5 to 20 s, so she
 * shifts her weight about twice a minute; otherwise the next span is another stand on the same foot.
 */
const SHIFT_CHANCE = 0.35
/**
 * The pelvis's offset toward one ankle, in half ankle spacings, at which the stand counts as carried by that leg. A
 * standing person's pelvis reaches about this far before the other foot comes off the ground.
 */
const SUPPORT_SIDE = 0.6
/** A stride phase that moves by more than this in one tick is a gait that restarted its stride, not one that advanced. */
const RESTART_STEP = 0.1
/** Seconds a restarted stride takes to blend in from the pose the last tick played. */
const RESTART_BLEND = 0.3

/** Per captured channel, the walk style value that sizes its swing about the stride mean; null for a channel no style sizes. */
const STYLED: readonly (keyof Pick<GaitStyle, 'armSwing' | 'torsoTwist' | 'pelvisTwist' | 'pelvisList'> | null)[] = CAPTURED_CHANNELS.map((channel) => {
  if (channel === 'hipsYaw')
    return 'pelvisTwist'
  if (channel === 'hipsRoll')
    return 'pelvisList'
  if (channel === 'lowerYaw' || channel === 'lowerHipsYaw' || channel === 'midYaw' || channel === 'upperYaw')
    return 'torsoTwist'
  return /(?:Flex|Elbow|ClavProt)$/.test(channel) ? 'armSwing' : null
})

/** What sizes the stand from outside the capture, each 1 at baseline. */
export interface CapturedLife {
  /** Playback rate of the idle clips: the emotion tempo. */
  rate: number
  /** Size of the idle clips' motion about the stand they hold: Natural's posture amplitude by the emotion's. */
  amplitude: number
  /** How readily she shifts her weight to the other foot: Natural's shift rate. */
  shift: number
}

interface IdleSpan {
  clip: number
  frame: number
  rate: number
}

/** Catmull-Rom through four neighbouring rows of `values`; `wrap` rows for a periodic clip, 0 for a clamped one. */
function sample(values: Float32Array, base: number, rows: number, wrap: boolean, at: number, out: Float32Array): void {
  const floor = Math.floor(at)
  const t = at - floor
  const row = (k: number) => base + (wrap ? ((floor + k) % rows + rows) % rows : Math.max(0, Math.min(rows - 1, floor + k))) * COUNT
  const a = row(-1)
  const b = row(0)
  const c = row(1)
  const d = row(2)
  const t2 = t * t
  const t3 = t2 * t
  const wa = -0.5 * t3 + t2 - 0.5 * t
  const wb = 1.5 * t3 - 2.5 * t2 + 1
  const wc = -1.5 * t3 + 2 * t2 + 0.5 * t
  const wd = 0.5 * t3 - 0.5 * t2
  for (let i = 0; i < COUNT; i++)
    out[i] = wa * values[a + i] + wb * values[b + i] + wc * values[c + i] + wd * values[d + i]
}

/**
 * The body's base motion, played from captured human movement (`CapturedLibrary`) instead of written as a recipe: how
 * she stands, shifts her weight and carries her arms, and how her trunk, head and arms move through a walking stride.
 * Standing plays the idle clips span after span, each cross-faded into a span drawn from the seed: usually another stand
 * on the same foot, and now and then one on the other, which is her weight shift. Walking plays the strides at the
 * gait's own stride phase, so the capture's arms and trunk keep time with the feet the gait plans.
 *
 * `offset` is what the performer adds to its channels: the captured pose less the rest pose the other generators start
 * from, so a layer that overrides a channel fades the capture out of it. A rig keeps its own arm hang where that is
 * wider than a person's (`BodyArmTraits.restAbduct`, which clears its clothes) and takes the capture's swing around it.
 */
export class BodyCapturedBase {
  /** In `BODY_CHANNELS` order; zero for every channel the capture does not drive. */
  readonly offset = new Float32Array(BODY_CHANNELS.length)
  /** The stand's support as the captured pelvis carries it, -1 on the left foot to 1 on the right. */
  support = 0
  private readonly random
  private readonly idle = new Float32Array(COUNT)
  private readonly next = new Float32Array(COUNT)
  private readonly walk = new Float32Array(COUNT)
  private readonly ahead = new Float32Array(COUNT)
  /** Per idle clip, the foot its stand is on: 1 left, -1 right, 0 both. */
  private readonly sides: readonly number[]
  /** Per captured channel: the performer channel it drives (-1 for none), its scale, and the rest value it replaces. */
  private readonly target = new Int16Array(COUNT).fill(-1)
  private readonly scale = new Float32Array(COUNT).fill(1)
  private readonly reference = new Float32Array(COUNT)
  private span: IdleSpan
  private fading: IdleSpan | null = null
  private fade = 0
  private stride = { current: 0, next: 0, phase: 0 }
  /** What the pose a restart left has over the restarted stride's, and how far its blend out has run, 0 to 1. */
  private readonly carry = new Float32Array(COUNT)
  private carried = 1
  /** Whether `walk` holds the pose the last tick played. */
  private walking = false
  private mode: NonNullable<BodyPerformanceInput['gait']>['mode'] = 'idle'
  /** Each captured channel's mean over every stride: what the walk style sizes the swing about. */
  private readonly strideMean = new Float32Array(COUNT)

  constructor(private readonly library: CapturedLibrary, traits: Pick<BodyRigTraits, 'legLength' | 'feet' | 'spineParent' | 'arms' | 'legIk'>, seed: number) {
    this.random = createRandomStream(deriveSeed(seed, 200))
    const map = (from: CapturedChannel, to: number, scale = 1, reference = 0) => {
      this.target[captured(from)] = to
      this.scale[captured(from)] = scale
      this.reference[captured(from)] = reference
    }
    if (traits.legIk) {
      map('pelvisSide', 0, Math.abs(traits.feet.left.ankle.x - traits.feet.right.ankle.x) / (2 * traits.legLength))
      map('pelvisY', 1)
      map('pelvisZ', 2)
    }
    const lower = traits.spineParent === 'hips' ? 'lowerHips' : 'lower'
    const trunk = [['hips', 3], [lower, 6], ['mid', 9], ['upper', 12], ['neck', 15], ['head', 18]] as const
    for (const [part, start] of trunk) {
      map(`${part}Yaw`, start)
      map(`${part}Pitch`, start + 1)
      map(`${part}Roll`, start + 2)
    }
    for (const side of SIDES) {
      ARM_JOINTS.forEach((joint, j) => {
        if (j < 2 && !traits.arms[side].clavicle)
          return
        // The rig's hang where it is wider than the capture's, so the swing rides on the rig's own clearance.
        const reference = joint === 'Abduct' ? Math.min(library.hangAbduct, traits.arms[side].restAbduct) : ARM_REST[j]
        map(`${side}${joint}`, ARM_START[side] + j, 1, reference)
      })
    }
    const { walk } = library
    for (let row = 0; row < walk.strides * walk.samples; row++) {
      for (let i = 0; i < COUNT; i++)
        this.strideMean[i] += walk.values[row * COUNT + i] / (walk.strides * walk.samples)
    }
    this.sides = library.idle.map(clip => Math.abs(clip.mean[PELVIS_SIDE]) < SIDE_CENTRE ? 0 : Math.sign(clip.mean[PELVIS_SIDE]))
    this.span = this.draw(null, 0)
    this.stride.current = this.drawStride(-1)
    this.stride.next = this.drawStride(this.stride.current)
  }

  /** The span after `previous`: a stand on another foot with a chance sized by `shift`, else one on the same foot. */
  private draw(previous: IdleSpan | null, shift: number): IdleSpan {
    const { idle } = this.library
    let clip = Math.floor(this.random() * idle.length)
    if (previous && idle.length > 1) {
      const shifting = this.random() < SHIFT_CHANCE * shift
      const pool: number[] = []
      for (let k = 0; k < idle.length; k++) {
        if (k !== previous.clip && (this.sides[k] !== this.sides[previous.clip]) === shifting)
          pool.push(k)
      }
      clip = pool.length ? pool[Math.floor(this.random() * pool.length)] : (previous.clip + 1 + Math.floor(this.random() * (idle.length - 1))) % idle.length
    }
    const { frames, hz } = idle[clip]
    const latest = Math.max(1, frames - 2 - (IDLE_SPAN + IDLE_FADE) * hz)
    return { clip, frame: 1 + this.random() * (latest - 1), rate: 1 + IDLE_RATE * (2 * this.random() - 1) }
  }

  private drawStride(previous: number): number {
    const { strides } = this.library.walk
    const stride = Math.floor(this.random() * strides)
    return stride === previous && strides > 1 ? (stride + 1 + Math.floor(this.random() * (strides - 1))) % strides : stride
  }

  private sampleIdle(span: IdleSpan, amplitude: number, out: Float32Array): void {
    const clip = this.library.idle[span.clip]
    sample(clip.values, 0, clip.frames, false, span.frame, out)
    for (let i = 0; i < COUNT; i++)
      out[i] = clip.mean[i] + amplitude * (out[i] - clip.mean[i])
  }

  /**
   * Advances `dt` seconds. Under a gait the stand gives the pelvis to it by its weight, and the share of that weight the
   * ordinary walk owns plays the strides at the gait's stride phase, sized by the walk style: its arm swing scales the
   * shoulders' and elbows' swing about their stride means, and its torso twist, pelvis twist and pelvis list scale
   * those turns.
   */
  step(dt: number, input: BodyPerformanceInput['gait'], life: Readonly<CapturedLife>): void {
    const gait = input?.weight ?? 0
    const walk = input?.walkForm ? input.weight : 0
    const stride = input?.stride ?? 0
    const { library } = this
    const clip = library.idle[this.span.clip]
    const rate = Math.max(0, life.rate)
    const amplitude = Math.max(0, life.amplitude)
    this.span.frame += dt * clip.hz * this.span.rate * rate
    if (!this.fading && clip.frames - 2 - this.span.frame <= IDLE_FADE * clip.hz * this.span.rate * rate) {
      this.fading = this.draw(this.span, life.shift)
      this.fade = 0
    }
    this.sampleIdle(this.span, amplitude, this.idle)
    if (this.fading) {
      this.fading.frame += dt * library.idle[this.fading.clip].hz * this.fading.rate * rate
      this.fade += dt / IDLE_FADE
      this.sampleIdle(this.fading, amplitude, this.next)
      const share = minJerk(this.fade)
      for (let i = 0; i < COUNT; i++)
        this.idle[i] += share * (this.next[i] - this.idle[i])
      if (this.fade >= 1) {
        this.span = this.fading
        this.fading = null
      }
    }
    if (walk > 0) {
      const state = this.stride
      const phase = stride - Math.floor(stride)
      const advance = phase - state.phase - Math.floor(phase - state.phase)
      // A new goal during a stop restarts the gait's stride at another phase while the walk still has its weight: half
      // a stride on when the other foot leads, a few hundredths when the same one does.
      const restarted = this.walking && (advance > RESTART_STEP || (input!.mode === 'starting' && this.mode !== 'starting'))
      if (restarted) {
        this.carry.set(this.walk)
      }
      // The stride phase wrapped: the stride that was cross-fading in is now the one playing.
      else if (phase < state.phase - 0.5) {
        state.current = state.next
        state.next = this.drawStride(state.current)
      }
      state.phase = phase
      const { samples, values } = library.walk
      sample(values, state.current * samples * COUNT, samples, true, phase * samples, this.walk)
      sample(values, state.next * samples * COUNT, samples, true, phase * samples, this.ahead)
      // Every stride is periodic, so the next one fades in over the second half of this one and is whole at the wrap.
      const share = minJerk((phase - 0.5) / 0.5)
      const style = input!.style
      for (let i = 0; i < COUNT; i++) {
        const value = this.walk[i] + share * (this.ahead[i] - this.walk[i])
        const size = STYLED[i]
        this.walk[i] = size ? this.strideMean[i] + style[size] * (value - this.strideMean[i]) : value
      }
      if (restarted) {
        for (let i = 0; i < COUNT; i++)
          this.carry[i] -= this.walk[i]
        this.carried = 0
      }
      if (this.carried < 1) {
        this.carried = Math.min(1, this.carried + dt / RESTART_BLEND)
        const left = 1 - minJerk(this.carried)
        for (let i = 0; i < COUNT; i++)
          this.walk[i] += left * this.carry[i]
      }
    }
    this.walking = walk > 0
    this.mode = input?.mode ?? 'idle'
    this.offset.fill(0)
    for (let i = 0; i < COUNT; i++) {
      const to = this.target[i]
      if (to < 0)
        continue
      // The gait plans the pelvis's travel over its own feet, so the capture's stand leaves the pelvis as the gait takes it.
      const value = to < 3 ? (1 - gait) * this.idle[i] : this.idle[i] + walk * (this.walk[i] - this.idle[i])
      this.offset[to] = this.scale[i] * (to < 3 ? value : value - this.reference[i])
    }
    this.support = Math.max(-1, Math.min(1, -(1 - gait) * this.idle[PELVIS_SIDE] / SUPPORT_SIDE))
  }
}
