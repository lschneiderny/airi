import type { LocomotionFrame } from '../locomotion'
import type { BodySide, WritableChannels } from './channels'

import { GAIT_STYLE_BOUNDS } from '../locomotion/style'
import { channelIndex, NECK_HEAD_SPLIT, SIDES } from './channels'
import { blendHand, writeHandShape } from './hand-shapes'

const trunk = {
  pelvisX: channelIndex('pelvisX'),
  pelvisY: channelIndex('pelvisY'),
  pelvisZ: channelIndex('pelvisZ'),
  hipsYaw: channelIndex('hipsYaw'),
  hipsRoll: channelIndex('hipsRoll'),
  lowerYaw: channelIndex('lowerYaw'),
  lowerPitch: channelIndex('lowerPitch'),
  lowerRoll: channelIndex('lowerRoll'),
  midYaw: channelIndex('midYaw'),
  midPitch: channelIndex('midPitch'),
  upperYaw: channelIndex('upperYaw'),
  upperPitch: channelIndex('upperPitch'),
  upperRoll: channelIndex('upperRoll'),
  neckYaw: channelIndex('neckYaw'),
  neckPitch: channelIndex('neckPitch'),
  headYaw: channelIndex('headYaw'),
  headPitch: channelIndex('headPitch'),
} as const

const swingChannels = {
  left: { flex: channelIndex('leftFlex'), elbow: channelIndex('leftElbow'), abduct: channelIndex('leftAbduct'), clavProt: channelIndex('leftClavProt'), twist: channelIndex('leftTwist'), pron: channelIndex('leftPron'), wflex: channelIndex('leftWflex'), clavElev: channelIndex('leftClavElev') },
  right: { flex: channelIndex('rightFlex'), elbow: channelIndex('rightElbow'), abduct: channelIndex('rightAbduct'), clavProt: channelIndex('rightClavProt'), twist: channelIndex('rightTwist'), pron: channelIndex('rightPron'), wflex: channelIndex('rightWflex'), clavElev: channelIndex('rightClavElev') },
} as const

/**
 * Writes one gait frame into the performer's `BODY_CHANNELS` table (`BodyPerformanceInput.gait.channels`): pelvis in
 * leg lengths, angles in radians, zero for every channel the gait does not drive. The gait models a positive
 * `pelvisLateral` as a shift toward the character's right (-X, `anchorDrop` in the locomotion module), while the
 * channel's +X is the character's left, so the sign flips. The walk's hand curl becomes the hand's offset from the
 * performer's nominal rest hand (`writeWalkHand`).
 */
export function writeGaitChannels(frame: LocomotionFrame, legLength: number, out: Float64Array): void {
  out.fill(0)
  const { body, armSwing } = frame
  out[trunk.pelvisX] = -body.pelvisLateral / legLength
  out[trunk.pelvisY] = -body.pelvisDrop / legLength
  out[trunk.pelvisZ] = body.pelvisForeAft / legLength
  out[trunk.hipsYaw] = body.lowerBodyYaw
  out[trunk.hipsRoll] = body.lowerBodyRoll
  out[trunk.lowerPitch] = body.spinePitch
  out[trunk.lowerRoll] = body.upperBodyRoll
  // The twist runs up the torso chain's three controls; the upper one reaches the top bone on every chain length.
  out[trunk.lowerYaw] = body.twist.lower
  out[trunk.midYaw] = body.twist.mid
  out[trunk.upperYaw] = body.twist.upper
  // The head counter is split between neck and head as the performer splits its own head rotations.
  out[trunk.neckYaw] = NECK_HEAD_SPLIT.neck * body.twist.head
  out[trunk.headYaw] = NECK_HEAD_SPLIT.head * body.twist.head
  out[trunk.upperPitch] = body.chestPitch
  out[trunk.midPitch] = body.midPitch
  out[trunk.neckPitch] = body.neckPitch
  out[trunk.headPitch] = body.headPitch
  out[trunk.upperRoll] = body.chestCounterRoll
  for (const side of SIDES) {
    out[swingChannels[side].flex] = armSwing[side].flexion
    out[swingChannels[side].elbow] = armSwing[side].elbowFlex
    out[swingChannels[side].abduct] = armSwing[side].abduct
    out[swingChannels[side].clavProt] = armSwing[side].clavProt
    out[swingChannels[side].clavElev] = armSwing[side].clavElev
    out[swingChannels[side].twist] = armSwing[side].twist
    out[swingChannels[side].pron] = armSwing[side].pronation
    out[swingChannels[side].wflex] = armSwing[side].wristFlex
    writeWalkHand(frame.handCurl, side, out)
  }
}

const walkHands = { rest: new Float64Array(26), open: new Float64Array(26), fist: new Float64Array(26) }
writeHandShape('relaxed', walkHands.rest)
writeHandShape('open', walkHands.open)
writeHandShape('fist', walkHands.fist)

/**
 * Writes the walk's hand (`LocomotionFrame.handCurl`) into `out` as one side's finger, thumb, spread and opposition
 * offsets from the performer's nominal rest hand, the `relaxed` shape (`DEFAULT_ARM_REST_POSE`). A hand curl of 1 is
 * the rest hand; toward the ends of `GAIT_STYLE_BOUNDS.handCurl` the hand blends in its closing order into the `open`
 * shape and into the `fist`, so the most closed walking hand is a fist with its thumb across the fingers, not the rest
 * hand's curl scaled past it.
 */
export function writeWalkHand(handCurl: number, side: BodySide, out: WritableChannels): void {
  const [least, most] = GAIT_STYLE_BOUNDS.handCurl
  const toward = handCurl < 1 ? walkHands.open : walkHands.fist
  const share = Math.min(1, handCurl < 1 ? (1 - handCurl) / (1 - least) : (handCurl - 1) / (most - 1))
  // In the hand's closing order (`blendHand`), so a walking hand partly closed toward the fist leads with its knuckles.
  const start = swingChannels[side].clavElev
  blendHand(walkHands.rest, toward, share, out, 0, 0, start)
  for (let j = 9; j < 26; j++)
    out[start + j] -= walkHands.rest[j]
}
