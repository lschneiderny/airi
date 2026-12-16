import type { SurfaceCheck } from '../contact/surface-contact'
import type { MovementPart } from '../movement/measure'

import * as v from 'valibot'

import { CONTACT_FLOORS } from '../secondary-replay/mesh'

/**
 * The secondary motion acceptance limits of #337. `status` stays `proposed` until the owner approves a version; until
 * then every verdict the judge gives is diagnostic and the milestone cannot close. An approved version records who
 * approved it and when, and later PRs judge their candidate against it unchanged: a limit never moves to clear a result.
 */
/** One rig's approved absence of a check: `check` is the check id without rate or recipe, as `checkFamily` keys it with its part. */
export interface SecondaryExemption {
  readonly rig: string
  readonly check: string
  readonly reason: string
}

export interface SecondaryLimits {
  readonly kind: 'motion3d-secondary-limits'
  readonly version: number
  readonly status: 'proposed' | 'approved'
  /** Set on approval: who approved the version, when, and the decision's link. */
  readonly approval: { readonly by: string, readonly at: string, readonly decision: string } | null
  /**
   * The checks a rig may skip because it has no part the check reads, each with the geometry reason the owner accepts.
   * An `inapplicable` verdict that no exemption of approved limits covers keeps the milestone open.
   */
  readonly exemptions: readonly SecondaryExemption[]
  readonly native: {
    /**
     * Per surface check: the deepest crossing allowed, model units (about 8 cm each), of a `crossing` case or beyond rest
     * of a `deeper-than-rest` case, in any uninterrupted interval.
     */
    readonly contactDepth: Readonly<Record<SurfaceCheck, number>>
    /** One-frame swings past `FAST_SWING_DEG` allowed per part, turns included. */
    readonly flips: number
    /** The largest anchor-relative vertex speed, bind heights per second: over the run, or in a `jump` run over each turn's first second. */
    readonly travel: Readonly<Record<MovementPart, number>>
    /** Frozen tip episodes allowed per part. */
    readonly frozen: number
    /** The narrowest skirt, as a share of its bind width. */
    readonly skirtMin: number
    /** `jump`: the 2 % settling time of each turn and part, seconds; a hold that never settles fails. */
    readonly settleSeconds: number
    /** `jump`: the anchor-relative peak in the last two seconds of each hold, bind heights per second. */
    readonly shake: number
    /** `settle`: the largest simulated bone turn per frame over the still end of the hold, degrees. */
    readonly restJitter: number
  }
  /** 30 and 144 Hz against the 60 Hz replay of the same recording, at common samples and at native updates. */
  readonly rates: {
    /** The largest anchor-relative vertex distance at a common sample, bind heights. */
    readonly positions: number
    /** The mean over vertices and samples, bind heights. */
    readonly positionsMean: number
    /** The largest difference in the tips' largest lag at a common sample, bind heights. */
    readonly lag: number
    /** The largest difference in skirt width, as a share of the bind width. */
    readonly skirtWidth: number
    /** The share of common samples whose crossing cases differ from 60 Hz. */
    readonly contactMismatch: number
    /** The depth floor, model units, one of `CONTACT_FLOORS`, below which an unmatched crossing case does not count. */
    readonly contactFloor: number
    /**
     * The largest one-update vertex move against 60 Hz's, as a factor beyond the band a correct solver spans: 1 (an
     * instantaneous step moves alike at every rate) to 60 / rate (smooth motion moves in proportion to the interval).
     */
    readonly stepExcess: number
  }
  /**
   * Per-rig regression protection, against an approved baseline judgement of the same cases: per check family (the
   * check id before its first `:`, rate and recipe prefixes dropped), how much worse than the case's baseline reading a
   * candidate may read, as `relative` times the baseline plus `absolute` in the check's own unit. It adds to the
   * quality limits above and never replaces them: a defect the baseline already had still fails its quality limit.
   */
  readonly regression: Readonly<Record<string, { readonly relative: number, readonly absolute: number }>>
  readonly transitions: {
    /** The native travel peak after the event against the same window of the `none` replay at the same rate, as a factor. */
    readonly recoveryPeakRatio: number
    /** The largest one-update move after the event against the `none` replay's, as a factor. */
    readonly recoveryStepRatio: number
  }
}

/**
 * Version 1, proposed for the owner's decision on #337. The numbers come from the clean baseline, the injected faults
 * and the textured clips described in the qa-tools README (Secondary motion baseline); each holds per case, never pooled.
 */
export const SECONDARY_LIMITS: SecondaryLimits = {
  kind: 'motion3d-secondary-limits',
  version: 1,
  status: 'proposed',
  approval: null,
  exemptions: [],
  native: {
    contactDepth: { 'arm-clothing': 0.05, 'arm-body': 0.05, 'garment-body': 0.05, 'hair-head': 0.05, 'garment-layers': 0.05 },
    flips: 0,
    travel: { hair: 8, cloth: 8 },
    frozen: 0,
    skirtMin: 0.5,
    settleSeconds: 2.5,
    shake: 0.05,
    restJitter: 0.5,
  },
  rates: {
    positions: 0.1,
    positionsMean: 0.01,
    lag: 0.05,
    skirtWidth: 0.1,
    contactMismatch: 0.25,
    contactFloor: 0,
    stepExcess: 2,
  },
  regression: {
    'contact': { relative: 0.1, absolute: 0.01 },
    'flips': { relative: 0, absolute: 0 },
    'travel': { relative: 0.1, absolute: 0.1 },
    'frozen': { relative: 0, absolute: 0 },
    'skirt': { relative: 0.05, absolute: 0 },
    'settle': { relative: 0.1, absolute: 0.1 },
    'shake': { relative: 0.1, absolute: 0.005 },
    'rest-jitter': { relative: 0.1, absolute: 0.01 },
    'positions': { relative: 0.1, absolute: 0.01 },
    'positions-mean': { relative: 0.1, absolute: 0.001 },
    'lag': { relative: 0.1, absolute: 0.005 },
    'step': { relative: 0.1, absolute: 0.1 },
    'skirt-width': { relative: 0.1, absolute: 0.01 },
    'contact-state': { relative: 0.1, absolute: 0.02 },
    'recovery': { relative: 0.1, absolute: 0.1 },
    'recovery-step': { relative: 0.1, absolute: 0.1 },
  },
  transitions: {
    recoveryPeakRatio: 2,
    recoveryStepRatio: 2,
  },
}

const threshold = v.pipe(v.number(), v.finite(), v.minValue(0))
const text = v.pipe(v.string(), v.trim(), v.nonEmpty())
const partLimits = v.strictObject({ hair: threshold, cloth: threshold })

/** The shape every limits file must have: each threshold a finite, non-negative number. */
const limitsSchema = v.object({
  exemptions: v.array(v.object({ rig: text, check: text, reason: text })),
  native: v.strictObject({
    contactDepth: v.strictObject({ 'arm-clothing': threshold, 'arm-body': threshold, 'garment-body': threshold, 'hair-head': threshold, 'garment-layers': threshold }),
    flips: threshold,
    travel: partLimits,
    frozen: threshold,
    skirtMin: threshold,
    settleSeconds: threshold,
    shake: threshold,
    restJitter: threshold,
  }),
  rates: v.strictObject({ positions: threshold, positionsMean: threshold, lag: threshold, skirtWidth: threshold, contactMismatch: threshold, contactFloor: v.picklist(CONTACT_FLOORS), stepExcess: threshold }),
  regression: v.record(v.string(), v.strictObject({ relative: threshold, absolute: threshold })),
  transitions: v.strictObject({ recoveryPeakRatio: threshold, recoveryStepRatio: threshold }),
})

/**
 * Why a limits value cannot be used, or null. Approved limits need a complete approval record and a reason for every
 * exemption; proposed limits may carry neither, and the judge reads them as diagnostic.
 */
export function limitsProblem(limits: SecondaryLimits): string | null {
  if (limits.kind !== 'motion3d-secondary-limits' || !Number.isInteger(limits.version) || limits.version < 1)
    return 'not a motion3d-secondary-limits value'
  if (limits.status !== 'proposed' && limits.status !== 'approved')
    return `unknown status ${String(limits.status)}`
  if (limits.status === 'approved') {
    const { approval } = limits
    if (!approval || typeof approval.by !== 'string' || !approval.by.trim() || typeof approval.at !== 'string' || Number.isNaN(Date.parse(approval.at)) || typeof approval.decision !== 'string' || !/^https:\/\/\S+$/.test(approval.decision))
      return 'approved limits need who approved them, when, and a link to the decision'
  }
  else if (limits.approval) {
    return 'proposed limits carry no approval'
  }
  const shape = v.safeParse(limitsSchema, limits)
  if (!shape.success)
    return `malformed limits: ${v.summarize(shape.issues)}`
  const unexplained = limits.exemptions.filter(entry => ![entry.rig, entry.check, entry.reason].every(text => typeof text === 'string' && text.trim()))
  if (unexplained.length)
    return `${unexplained.length} exemptions lack a rig, check or reason`
  return null
}
