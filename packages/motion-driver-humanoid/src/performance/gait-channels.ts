import type { LocomotionFrame } from '../locomotion'
import type { BodySide } from './channels'

import { GAIT_STYLE_BOUNDS } from '../locomotion/style'
import { channelIndex, SIDES } from './channels'
import { blendHand, writeHandShape } from './hand-shapes'

const trunk = {
  pelvisX: channelIndex('pelvisX'),
  pelvisY: channelIndex('pelvisY'),
  pelvisZ: channelIndex('pelvisZ'),
  lowerPitch: channelIndex('lowerPitch'),
  lowerRoll: channelIndex('lowerRoll'),
  upperPitch: channelIndex('upperPitch'),
  neckPitch: channelIndex('neckPitch'),
} as const

const armChannels = {
  left: { elbow: channelIndex('leftElbow'), abduct: channelIndex('leftAbduct'), clavProt: channelIndex('leftClavProt'), wflex: channelIndex('leftWflex'), clavElev: channelIndex('leftClavElev') },
  right: { elbow: channelIndex('rightElbow'), abduct: channelIndex('rightAbduct'), clavProt: channelIndex('rightClavProt'), wflex: channelIndex('rightWflex'), clavElev: channelIndex('rightClavElev') },
} as const

/**
 * Writes what the gait itself moves above the feet into the performer's `BODY_CHANNELS` table
 * (`BodyPerformanceInput.gait.channels`): pelvis in leg lengths, angles in radians, zero elsewhere. The stride's trunk,
 * head and arms are the captured base's; the gait adds the trunk's lean into the walk and its roll into a turn, and the
 * walk style's offsets from the neutral carriage (`GaitStyle`: head, fold, elbow carry, arm out, wrist carry).
 *
 * The gait models a positive `pelvisLateral` as a shift toward the character's right (-X, `anchorDrop` in the
 * locomotion module), while the channel's +X is the character's left, so the sign flips. The walk's hand curl becomes
 * the hand's offset from the performer's nominal rest hand (`writeWalkHand`).
 */
export function writeGaitChannels(frame: LocomotionFrame, legLength: number, out: Float64Array): void {
  out.fill(0)
  const { body, style } = frame
  out[trunk.pelvisX] = -body.pelvisLateral / legLength
  out[trunk.pelvisY] = -body.pelvisDrop / legLength
  out[trunk.pelvisZ] = body.pelvisForeAft / legLength
  out[trunk.lowerPitch] = 0.6 * body.lean
  out[trunk.upperPitch] = 0.4 * body.lean + style.fold
  out[trunk.lowerRoll] = body.turnRoll
  // The head keeps half of a forward-leaning style's lean off its line of sight.
  out[trunk.neckPitch] = style.head - 0.5 * (style.lean + style.fold)
  for (const side of SIDES) {
    out[armChannels[side].elbow] = style.elbowCarry
    out[armChannels[side].abduct] = style.armOut
    // A folded chest rounds the shoulders forward by half its angle.
    out[armChannels[side].clavProt] = 0.5 * style.fold
    out[armChannels[side].wflex] = -style.wristCarry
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
export function writeWalkHand(handCurl: number, side: BodySide, out: { [index: number]: number }): void {
  const [least, most] = GAIT_STYLE_BOUNDS.handCurl
  const toward = handCurl < 1 ? walkHands.open : walkHands.fist
  const share = Math.min(1, handCurl < 1 ? (1 - handCurl) / (1 - least) : (handCurl - 1) / (most - 1))
  // In the hand's closing order (`blendHand`), so a walking hand partly closed toward the fist leads with its knuckles.
  const start = armChannels[side].clavElev
  blendHand(walkHands.rest, toward, share, out, 0, 0, start)
  for (let j = 9; j < 26; j++)
    out[start + j] -= walkHands.rest[j]
}
