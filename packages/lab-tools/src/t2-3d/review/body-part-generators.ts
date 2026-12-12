import type { BodyChannel } from '@proj-airi/motion-driver-humanoid/performance'

import type { BodyPart } from './store'

import { BODY_CHANNELS } from '@proj-airi/motion-driver-humanoid/performance'

import { BODY_PARTS } from './store'

const LEGS = ['left-leg', 'right-leg'] as const satisfies readonly BodyPart[]

/**
 * The blocks of the body performer's channels (`BODY_CHANNELS`) a generator writes, and the body parts each block
 * poses. The neck holds with the head and with the shoulders, as on the motion review site.
 */
const GROUP_PARTS = {
  pelvis: ['hips'],
  hips: ['hips'],
  trunk: ['trunk'],
  neck: ['head', 'neck-shoulders'],
  head: ['head'],
  clavicle: ['neck-shoulders'],
  arm: ['left-arm', 'right-arm'],
  wrist: ['left-hand', 'right-hand'],
  fingers: ['left-hand', 'right-hand'],
  foot: ['feet'],
} as const satisfies Record<string, readonly BodyPart[]>
type ChannelGroup = keyof typeof GROUP_PARTS

const ARMS_AND_HANDS = ['left-arm', 'right-arm', 'left-hand', 'right-hand'] as const satisfies readonly BodyPart[]
const ABOVE_THE_TRUNK = ['head', 'neck-shoulders', ...ARMS_AND_HANDS] as const satisfies readonly BodyPart[]

/**
 * The body parts a block moves without posing them, because they hang from what it poses: a breath that pitches the
 * trunk moves the head in the world. No channel poses a leg: the foot stage solves each leg between the pelvis and its
 * foot, so what moves the pelvis or pitches a foot bends the legs. The lower body bone carries the trunk on the rigs
 * whose spine hangs from it.
 */
const CARRIED: Record<ChannelGroup, readonly BodyPart[]> = {
  pelvis: ['trunk', ...ABOVE_THE_TRUNK, ...LEGS],
  hips: ['trunk', ...ABOVE_THE_TRUNK, ...LEGS],
  trunk: ABOVE_THE_TRUNK,
  neck: [],
  head: [],
  clavicle: ARMS_AND_HANDS,
  arm: ['left-hand', 'right-hand'],
  wrist: [],
  fingers: [],
  foot: LEGS,
}

/** The block a performer channel belongs to, or undefined for a channel no rule here knows. */
function groupOfChannel(channel: BodyChannel): ChannelGroup | undefined {
  const sided = /^(?:left|right)(.+)$/.exec(channel)?.[1]
  if (sided === undefined)
    return (['pelvis', 'hips', 'neck', 'head'] as const).find(group => channel.startsWith(group)) ?? (/^(?:lower|mid|upper)(?:Yaw|Pitch|Roll)$/.test(channel) ? 'trunk' : undefined)
  if (sided.startsWith('Clav'))
    return 'clavicle'
  if (['Flex', 'Abduct', 'Twist', 'Elbow', 'Pron'].includes(sided))
    return 'arm'
  if (sided === 'Wflex' || sided === 'Wdev')
    return 'wrist'
  if (/^(?:Thumb|Index|Middle|Ring|Little)\d$/.test(sided) || sided === 'Spread' || sided === 'Opposition')
    return 'fingers'
  return sided === 'FootPitch' || sided === 'ToeBend' ? 'foot' : undefined
}

/** The body parts a performer channel poses: its block's parts, on the channel's own side where it has one. */
export function partsOfChannel(channel: BodyChannel): readonly BodyPart[] {
  const group = groupOfChannel(channel)
  if (!group)
    return []
  const side = /^(left|right)/.exec(channel)?.[1]
  return GROUP_PARTS[group].filter(part => !side || !/^(?:left|right)-/.test(part) || part.startsWith(side))
}

/** The performer's channels that pose a body part. The legs have none. */
export function channelsOfPart(part: BodyPart): BodyChannel[] {
  return BODY_CHANNELS.filter(channel => partsOfChannel(channel).includes(part))
}

/** A writer of generated MMD body motion. */
export interface Generator {
  readonly id: string
  /** What it makes, in a phrase. */
  readonly what: string
  /** Where it is, by repository path and symbol. */
  readonly code: readonly [path: string, symbol: string]
  /** The channel blocks it can write. */
  readonly writes: readonly ChannelGroup[]
  /**
   * Body parts it moves by other means than a channel: the support, a foot's target, a step, the facing. One that
   * places the hips this way carries what the pelvis carries.
   */
  readonly also?: readonly BodyPart[]
}

const PERFORMANCE = 'packages/motion-driver-humanoid/src/performance'
const MMD_BODY = 'packages/stage-ui-mmd/src/composables/mmd/body'

/**
 * Every generator that can move a body part of the MMD body under Natural, with the blocks each can write. A finding
 * lists the ones that reach the marked part as candidates. The list says what a generator can do, not what it did at
 * the mark: only the events of the finding's window narrow that down.
 *
 * The test beside this file fails when the performer gains a module this list and `SUPPORT_MODULES` do not name, when
 * the performer builds a class of a generator module or `createPerformanceLayers` registers a layer that this list
 * does not cite, and when a path here no longer exists. A user's imported clips are not listed: a headless run plays
 * none.
 */
export const GENERATORS: readonly Generator[] = [
  { id: 'posture', what: 'the stand: weight shifts, sway and drift, and the head attitude and accents Natural sends', code: [`${PERFORMANCE}/posture.ts`, 'BodyPosture'], writes: ['pelvis', 'hips', 'trunk', 'neck', 'head', 'foot'] },
  { id: 'natural-head', what: 'Natural\'s head motion, which the posture gives to the head and the neck and, for its slow yaw and pep\'s sway, to the trunk', code: [`${MMD_BODY}/intent.ts`, 'MMDBodyIntent'], writes: ['trunk', 'neck', 'head'] },
  { id: 'breath', what: 'breathing and sighs', code: [`${PERFORMANCE}/breath.ts`, 'BodyBreath'], writes: ['trunk', 'clavicle', 'arm'] },
  { id: 'head-steadying', what: 'the head and neck turning against the trunk\'s own motion', code: [`${PERFORMANCE}/index.ts`, 'steadyHead'], writes: ['neck', 'head'] },
  { id: 'gaze', what: 'gaze shifts: the head, the neck and the trunk turning to the gaze goal', code: [`${PERFORMANCE}/gaze.ts`, 'BodyGaze'], writes: ['trunk', 'neck', 'head'] },
  { id: 'arms', what: 'the arms\' rest hang, their noise and their followers, which every arm motion passes through', code: [`${PERFORMANCE}/arms.ts`, 'BodyArms'], writes: ['clavicle', 'arm', 'wrist', 'fingers'] },
  { id: 'hand-life', what: 'the resting hand\'s slow changes', code: [`${PERFORMANCE}/hand-life.ts`, 'HandLife'], writes: ['fingers'] },
  { id: 'arm-corrector', what: 'keeping the arms out of the body: it pushes an arm clear or holds its last clear pose', code: [`${PERFORMANCE}/collision.ts`, 'BodyCollision'], writes: ['clavicle', 'arm', 'wrist', 'fingers'] },
  { id: 'gait', what: 'the walk: the pelvis, the trunk\'s twist and pitch, the head counter, the arm swing, the walking hand and each foot\'s path', code: [`${PERFORMANCE}/gait-channels.ts`, 'writeGaitChannels'], writes: ['pelvis', 'hips', 'trunk', 'neck', 'head', 'clavicle', 'arm', 'wrist', 'fingers'], also: [...LEGS, 'feet'] },
  { id: 'turn-planner', what: 'turns on the spot: the facing, the turn steps and the weight on the standing foot', code: ['packages/motion-driver-humanoid/src/look-at/turn-planner.ts', 'createTurnPlanner'], writes: [], also: ['hips', ...LEGS, 'feet'] },
  { id: 'foot-contact', what: 'planting the feet and solving each leg between the pelvis and its foot', code: [`${MMD_BODY}/feet.ts`, 'MMDFootContact'], writes: [], also: [...LEGS, 'feet'] },
  { id: 'emotion', what: 'held emotion postures', code: [`${PERFORMANCE}/emotions.ts`, 'createEmotionLayer'], writes: ['pelvis', 'hips', 'trunk', 'neck', 'clavicle', 'arm', 'wrist', 'fingers'] },
  { id: 'rest', what: 'the clip-free rest and doze', code: [`${PERFORMANCE}/rest.ts`, 'createRestLayer'], writes: ['pelvis', 'trunk', 'neck', 'head', 'clavicle', 'arm'] },
  { id: 'act', what: 'idle acts', code: [`${PERFORMANCE}/acts.ts`, 'createActLayer'], writes: ['pelvis', 'hips', 'trunk', 'neck', 'head', 'clavicle', 'arm', 'wrist', 'fingers', 'foot'] },
  { id: 'gesture', what: 'co-speech gestures and the arm forms other layers ask it to hold', code: [`${PERFORMANCE}/gestures.ts`, 'createGestureLayers'], writes: ['trunk', 'neck', 'head', 'clavicle', 'arm', 'wrist', 'fingers'] },
  { id: 'talk-head', what: 'the head\'s own turns, nods and tilts while she speaks, which the gesture body layer plays', code: [`${PERFORMANCE}/talk-head.ts`, 'TalkHead'], writes: ['neck', 'head'] },
  { id: 'talk-trunk', what: 'the chest\'s and the hips\' own turns, nods and leans while she speaks standing, which the gesture body layer plays', code: [`${PERFORMANCE}/talk-trunk.ts`, 'TalkTrunk'], writes: ['hips', 'trunk'] },
  { id: 'cue', what: 'cue gestures: the nod, the shake, the shrug, the lean and the glance', code: [`${PERFORMANCE}/cues.ts`, 'createCueLayer'], writes: ['trunk', 'neck', 'head', 'clavicle', 'arm', 'wrist'] },
  { id: 'reaction', what: 'touch reactions', code: [`${PERFORMANCE}/reactions.ts`, 'createReactionLayer'], writes: ['pelvis', 'trunk', 'neck', 'clavicle', 'arm', 'fingers'] },
]

/**
 * The performer's modules that pose nothing by themselves: its contracts, its solvers and the data its generators
 * read. `act-scripts.ts`, `gesture-arms.ts`, `gesture-forms.ts` and `phrases.ts` belong to the act and gesture layers.
 */
export const SUPPORT_MODULES: readonly string[] = ['act-scripts.ts', 'arm-key.ts', 'channels.ts', 'colliders.ts', 'contracts.ts', 'gesture-arms.ts', 'gesture-forms.ts', 'hand-shapes.ts', 'layers.ts', 'phrases.ts', 'reach.ts', 'skeleton.ts', 'stack.ts']

/** The body parts a generator poses or places itself. */
export function partsOfGenerator(generator: Generator): BodyPart[] {
  const parts = new Set<BodyPart>([...generator.writes.flatMap(group => GROUP_PARTS[group]), ...generator.also ?? []])
  return BODY_PARTS.filter(part => parts.has(part))
}

/** A generator that can move a body part. */
export interface Candidate {
  readonly generator: Generator
  /** True when it poses or places the part itself; false when it only moves what the part hangs from. */
  readonly direct: boolean
}

/** The generators that can move a body part, in the list's order. */
export function candidateGenerators(part: BodyPart): Candidate[] {
  return GENERATORS.flatMap((generator): Candidate[] => {
    if (partsOfGenerator(generator).includes(part))
      return [{ generator, direct: true }]
    const carried = [...generator.writes, ...(generator.also?.includes('hips') ? ['pelvis' as const] : [])].some(group => CARRIED[group].includes(part))
    return carried ? [{ generator, direct: false }] : []
  })
}
