import type { GaitStyle, GaitStyleKey, MutableGaitStyle } from '@proj-airi/motion-driver-humanoid/locomotion'
import type { MotionTraceSource } from '@proj-airi/motion-driver-humanoid/motion-trace'

import type { Motion3dMood, Motion3dScenario } from '../scenarios'
import type { Motion3dFault } from './faults'

import { errorMessageFrom } from '@moeru/std'
import { GAIT_STYLE_BOUNDS, GAIT_STYLE_KEYS, NEUTRAL_GAIT_STYLE } from '@proj-airi/motion-driver-humanoid/locomotion'

import * as v from 'valibot'

import { motion3dScenarios } from '../scenarios'
import { MOTION3D_FAULTS, motion3dFault } from './faults'
import { parseSecondaryFaults } from './secondary-fault'

/** A run recipe that cannot be parsed or read back; `qa:motion3d run`, `frames` and `clip` refuse it with exit 2. */
export class Motion3dUsageError extends Error {
  override readonly name = 'Motion3dUsageError'
}

/**
 * The knobs a headless MMD run takes beyond its scenario, seed and length. Each is recorded in the trace source detail
 * only when it moves the run off its default, so a run without it stays byte-identical.
 */
export interface Motion3dRunKnobs {
  /**
   * `off` sets no idle drive, so Natural's idle scheduler stays inert (the acts-off pair of `lab:motion3d report idle-acts`), and
   * is recorded in the trace source as `acts: 'off'`; `on` records nothing. On a scenario without an idle drive the
   * switch changes nothing but that record.
   */
  readonly acts: 'on' | 'off'
  /** A walk style the body walks with instead of its own; recorded in the trace source when set. */
  readonly walkStyle?: GaitStyle | null
  /** A mood the body reads instead of Natural's until a scenario's first `mood` cue; recorded in the trace source when set. */
  readonly mood?: Motion3dMood | null
  /** The user energy until the scenario's first `energy` cue; recorded in the trace source when set. */
  readonly energy?: number | null
  /** The character's pep for the whole run, 0 by default; recorded in the trace source only above 0. */
  readonly pep?: number
  /**
   * A generator broken on purpose, for the motion review's word examples; recorded in the trace source by name when set.
   * QA-only: no card or setting of the app can reach it.
   */
  readonly fault?: Motion3dFault | null
  /**
   * Hair or cloth faults written into the run's skeleton after physics (`flip:<bone>@<s>` or `freeze:<bone>@<from>-<to>`,
   * `;`-separated, scored seconds), so a textured replay of the run shows the fault its report finds. QA-only, recorded
   * in the trace source as written when set.
   */
  readonly secondaryFault?: string | null
}

/** Everything that decides a headless MMD run's motion besides the model and the checkout. */
export interface Motion3dRunRecipe extends Motion3dRunKnobs {
  readonly scenario: Motion3dScenario
  readonly seed: number
  readonly seconds: number
  readonly warmupSeconds: number
}

/** One knob's compact clip label, for example `pep 0.5`. */
export interface RunRecipeLabel {
  readonly key: keyof Motion3dRunKnobs
  readonly text: string
}

/**
 * The `parseArgs` options of the recipe's flags. Every value is a string, parsed by `runRecipeFrom`, which applies the
 * defaults, so a caller that builds `values` by hand gets the same recipe as one that parses an argv.
 */
export const RUN_RECIPE_OPTIONS = {
  'scenario': { type: 'string' },
  'seed': { type: 'string' },
  'seconds': { type: 'string' },
  'warmup': { type: 'string' },
  'acts': { type: 'string' },
  'walk-style': { type: 'string' },
  'mood': { type: 'string' },
  'energy': { type: 'string' },
  'pep': { type: 'string' },
  'fault': { type: 'string' },
  'secondary-fault': { type: 'string' },
} as const

export type RunRecipeValues = { readonly [K in keyof typeof RUN_RECIPE_OPTIONS]?: string }

/** The one factor angles are parsed with, and divided by again to be written back. */
const RADIANS_PER_DEGREE = Math.PI / 180

/** Style values given in degrees on the command line. */
const ANGLE_KEYS: ReadonlySet<GaitStyleKey> = new Set(['elbowCarry', 'armOut', 'lean', 'head', 'wristCarry', 'fold'])

/**
 * `key=value,...` over `GaitStyle`'s keys, angles in degrees; unnamed keys keep the neutral walk's value. A value outside
 * `GAIT_STYLE_BOUNDS` is refused rather than clamped, so a run records the style it was asked for.
 */
function parseWalkStyle(text: string): GaitStyle {
  const style: MutableGaitStyle = { ...NEUTRAL_GAIT_STYLE }
  const pairs = text.split(',')
  if (pairs.some(pair => pair.split('=').length !== 2))
    throw new Motion3dUsageError('--walk-style must be one or more key=value assignments separated by commas')
  for (const pair of pairs) {
    const [name = '', raw = ''] = pair.split('=')
    const key = GAIT_STYLE_KEYS.find(candidate => candidate === name)
    if (!key)
      throw new Motion3dUsageError(`--walk-style keys must be among: ${GAIT_STYLE_KEYS.join(', ')}`)
    if (raw.trim() === '')
      throw new Motion3dUsageError(`--walk-style ${key} needs a value`)
    const value = Number(raw) * (ANGLE_KEYS.has(key) ? RADIANS_PER_DEGREE : 1)
    const [min, max] = GAIT_STYLE_BOUNDS[key]
    if (!Number.isFinite(value) || value < min - 1e-9 || value > max + 1e-9)
      throw new Motion3dUsageError(`--walk-style ${key} must lie within its bounds`)
    style[key] = value
  }
  return style
}

/**
 * A style value as `--walk-style` takes it: angles in the shortest degree text that parses back to the same radians,
 * other values as they are. An angle no degree text reproduces (one not parsed from degrees) is written to full
 * precision and parses back within rounding.
 */
function walkStyleText(key: GaitStyleKey, value: number): string {
  if (!ANGLE_KEYS.has(key))
    return String(value)
  // Dividing by the parser's own factor undoes its multiplication, where `* 180 / Math.PI` can land one ulp off.
  const degrees = value / RADIANS_PER_DEGREE
  for (let digits = 1; digits <= 17; digits++) {
    const text = String(Number(degrees.toPrecision(digits)))
    if (Number(text) * RADIANS_PER_DEGREE === value)
      return text
  }
  return String(degrees)
}

/** `valence,arousal,tension`: the mood the body reads, held for the whole run. */
function parseMood(text: string): Motion3dMood {
  const parts = text.split(',')
  if (parts.length !== 3 || parts.some(part => part.trim() === ''))
    throw new Motion3dUsageError('--mood must be valence,arousal,tension')
  const [valence, arousal, tension] = parts.map(Number)
  const unit = (value: number | undefined, min: number) => value !== undefined && Number.isFinite(value) && value >= min && value <= 1
  if (!unit(valence, -1) || !unit(arousal, -1) || !unit(tension, 0))
    throw new Motion3dUsageError('--mood must be valence,arousal,tension with valence and arousal in [-1, 1] and tension in [0, 1]')
  return { valence: valence as number, arousal: arousal as number, tension: tension as number }
}

/** A number flag in [0, 1]; an empty value is refused rather than read as 0. */
function parseUnit(flag: string, text: string): number {
  const value = text.trim() === '' ? Number.NaN : Number(text)
  if (!(value >= 0) || !(value <= 1))
    throw new Motion3dUsageError(`--${flag} must lie in [0, 1]`)
  return value
}

/** The fault a name names; an unknown name is refused with the names there are. */
function parseFault(name: string): Motion3dFault {
  const fault = motion3dFault(name)
  if (!fault)
    throw new Motion3dUsageError(`--fault must be one of: ${MOTION3D_FAULTS.map(known => known.name).join(', ')}`)
  return fault
}

/** A `--secondary-fault` value, checked and written back with single `;` separators. */
function parseSecondaryFault(text: string): string {
  usage('--secondary-fault', () => parseSecondaryFaults(text))
  return text.split(';').map(part => part.trim()).join(';')
}

/** Runs `read`, turning any failure into a `Motion3dUsageError` that names what was read. */
function usage<T>(what: string, read: () => T): T {
  try {
    return read()
  }
  catch (error) {
    if (error instanceof Motion3dUsageError)
      throw error
    throw new Motion3dUsageError(`${what}: ${errorMessageFrom(error) ?? 'unreadable'}`, { cause: error })
  }
}

/** The run recipe the flags name, with the scenario's length and warm-up when they name none. */
export function runRecipeFrom(values: RunRecipeValues): Motion3dRunRecipe & Required<Motion3dRunKnobs> {
  const scenario = motion3dScenarios.find(entry => entry.id === values.scenario)
  if (!scenario)
    throw new Motion3dUsageError(`--scenario must be one of: ${motion3dScenarios.map(entry => entry.id).join(', ')}`)
  const seed = Number(values.seed ?? '1')
  const seconds = Number(values.seconds ?? scenario.seconds)
  const warmupSeconds = Number(values.warmup ?? scenario.warmupSeconds)
  if (!Number.isSafeInteger(seed))
    throw new Motion3dUsageError('--seed must be a safe integer')
  const maxSeconds = scenario.maxSeconds ?? 120
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > maxSeconds || Math.round(seconds * 60) < 1)
    throw new Motion3dUsageError(`--seconds must be positive, at most ${maxSeconds} for ${scenario.id}, and include at least one 60 Hz frame`)
  if (scenario.minSeconds !== undefined && seconds < scenario.minSeconds)
    throw new Motion3dUsageError(`--seconds must be at least ${scenario.minSeconds} for ${scenario.id}`)
  if (!Number.isFinite(warmupSeconds) || warmupSeconds < 0 || warmupSeconds > 120)
    throw new Motion3dUsageError('--warmup must be between 0 and 120 seconds')
  const acts = (['on', 'off'] as const).find(value => value === (values.acts ?? 'on'))
  if (!acts)
    throw new Motion3dUsageError('--acts must be on or off')
  return {
    scenario,
    seed,
    seconds,
    warmupSeconds,
    acts,
    walkStyle: values['walk-style'] === undefined ? null : parseWalkStyle(values['walk-style']),
    mood: values.mood === undefined ? null : parseMood(values.mood),
    energy: values.energy === undefined ? null : parseUnit('energy', values.energy),
    pep: values.pep === undefined ? 0 : parseUnit('pep', values.pep),
    fault: values.fault === undefined ? null : parseFault(values.fault),
    secondaryFault: values['secondary-fault'] === undefined ? null : parseSecondaryFault(values['secondary-fault']),
  }
}

/**
 * How each knob is recorded, named and written as an argument. Keyed by the knobs type, so a new knob fails typecheck until it has all three; the
 * insertion order is the order the trace source detail records them in, which a recorded trace's bytes depend on.
 */
const RUN_RECIPE_KNOBS: { readonly [K in keyof Motion3dRunKnobs]-?: {
  /** The detail entry, or null for a value that records nothing. */
  readonly detail: (knobs: Motion3dRunKnobs) => string | number | null
  /** The clip label, or null for a value that names nothing. */
  readonly label: (knobs: Motion3dRunKnobs) => string | null
  /** The `--flag=value` argument that sets the value, or null for the flag's default. */
  readonly argument: (knobs: Motion3dRunKnobs) => string | null
} } = {
  acts: {
    detail: knobs => knobs.acts === 'off' ? 'off' : null,
    label: knobs => knobs.acts === 'off' ? 'acts off' : null,
    argument: knobs => knobs.acts === 'off' ? '--acts=off' : null,
  },
  walkStyle: {
    detail: knobs => knobs.walkStyle ? JSON.stringify(knobs.walkStyle) : null,
    argument: (knobs) => {
      const style = knobs.walkStyle
      if (!style)
        return null
      // Every key, so the run repeats at a checkout whose neutral walk differs.
      return `--walk-style=${GAIT_STYLE_KEYS.map(key => `${key}=${walkStyleText(key, style[key])}`).join(',')}`
    },
    label: (knobs) => {
      const style = knobs.walkStyle
      if (!style)
        return null
      const styled = GAIT_STYLE_KEYS.filter(key => style[key] !== NEUTRAL_GAIT_STYLE[key])
      return `style ${styled.join(', ') || 'neutral'}`
    },
  },
  mood: {
    detail: knobs => knobs.mood ? JSON.stringify(knobs.mood) : null,
    label: knobs => knobs.mood ? `mood ${knobs.mood.valence},${knobs.mood.arousal},${knobs.mood.tension}` : null,
    argument: knobs => knobs.mood ? `--mood=${knobs.mood.valence},${knobs.mood.arousal},${knobs.mood.tension}` : null,
  },
  energy: {
    detail: knobs => knobs.energy ?? null,
    label: knobs => knobs.energy != null ? `energy ${knobs.energy}` : null,
    argument: knobs => knobs.energy != null ? `--energy=${knobs.energy}` : null,
  },
  pep: {
    // Pep 0 records nothing, so `--pep 0` and no option give byte-identical traces.
    detail: knobs => knobs.pep ? knobs.pep : null,
    label: knobs => knobs.pep ? `pep ${knobs.pep}` : null,
    argument: knobs => knobs.pep ? `--pep=${knobs.pep}` : null,
  },
  fault: {
    // Only a run with a fault records one, so a run without it stays byte-identical to a run before faults existed.
    detail: knobs => knobs.fault?.name ?? null,
    label: knobs => knobs.fault ? `fault ${knobs.fault.name}` : null,
    argument: knobs => knobs.fault ? `--fault=${knobs.fault.name}` : null,
  },
  secondaryFault: {
    detail: knobs => knobs.secondaryFault ?? null,
    label: knobs => knobs.secondaryFault ? `secondary fault ${knobs.secondaryFault}` : null,
    argument: knobs => knobs.secondaryFault ? `--secondary-fault=${knobs.secondaryFault}` : null,
  },
}

/** The trace source detail keys the knobs record under, in recorded order. */
export const RUN_RECIPE_DETAIL_KEYS = Object.keys(RUN_RECIPE_KNOBS) as readonly (keyof Motion3dRunKnobs)[]

/** The trace source detail entries of a run's knobs, in recorded order; a knob at its default records nothing. */
export function runRecipeDetail(knobs: Motion3dRunKnobs): Record<string, string | number> {
  const detail: Record<string, string | number> = {}
  for (const key of RUN_RECIPE_DETAIL_KEYS) {
    const value = RUN_RECIPE_KNOBS[key].detail(knobs)
    if (value !== null)
      detail[key] = value
  }
  return detail
}

/** The compact label of each knob a run set, in recorded order: `acts off`, `style armSwing, head`, `mood v,a,t`, `energy e`, `pep p`. */
export function runRecipeLabels(knobs: Motion3dRunKnobs): RunRecipeLabel[] {
  return RUN_RECIPE_DETAIL_KEYS.flatMap((key) => {
    const text = RUN_RECIPE_KNOBS[key].label(knobs)
    return text === null ? [] : [{ key, text }]
  })
}

/** The acts switch a run recorded; reads no other entry, so it cannot fail. */
export function recordedActs(detail: MotionTraceSource['detail']): 'on' | 'off' {
  return detail.acts === 'off' ? 'off' : 'on'
}

const recordedMoodSchema = v.strictObject({ valence: v.number(), arousal: v.number(), tension: v.number() })
const recordedWalkStyleSchema = v.record(v.picklist(GAIT_STYLE_KEYS), v.number())

/** The knobs a run recorded in its trace source detail, so a replay can reproduce it; a malformed entry is a `Motion3dUsageError`. */
export function recordedKnobs(detail: MotionTraceSource['detail']): Required<Motion3dRunKnobs> {
  const { walkStyle, mood } = detail
  return {
    acts: recordedActs(detail),
    walkStyle: typeof walkStyle === 'string' ? usage('recorded walkStyle', () => ({ ...NEUTRAL_GAIT_STYLE, ...v.parse(recordedWalkStyleSchema, JSON.parse(walkStyle)) })) : null,
    mood: typeof mood === 'string' ? usage('recorded mood', () => v.parse(recordedMoodSchema, JSON.parse(mood))) : null,
    energy: typeof detail.energy === 'number' ? detail.energy : null,
    pep: typeof detail.pep === 'number' ? detail.pep : 0,
    fault: typeof detail.fault === 'string' ? usage('recorded fault', () => parseFault(String(detail.fault))) : null,
    secondaryFault: typeof detail.secondaryFault === 'string' ? parseSecondaryFault(detail.secondaryFault) : null,
  }
}

/** The recipe of a stored run: its summary's scenario, seed and length, and the knobs its trace source recorded. */
export function readRunRecipe(source: MotionTraceSource, summaryScenario: { readonly id: string, readonly seed: number, readonly seconds: number, readonly warmupSeconds: number }): Motion3dRunRecipe {
  const scenario = motion3dScenarios.find(entry => entry.id === summaryScenario.id)
  if (!scenario)
    throw new Motion3dUsageError(`unknown scenario ${summaryScenario.id}`)
  return { scenario, seed: summaryScenario.seed, seconds: summaryScenario.seconds, warmupSeconds: summaryScenario.warmupSeconds, ...recordedKnobs(source.detail) }
}

/**
 * The `qa:motion3d run` arguments that reproduce a recipe, every valued flag in its `--flag=value` form so a negative
 * seed or mood cannot read as a flag: scenario, seed, seconds and warm-up, then each knob off its default in recorded
 * order. They parse back to the same recipe, exactly for every recorded run: walk style angles round-trip exactly when
 * they were parsed from degrees, as the runner's always are.
 */
export function runRecipeArguments(recipe: Motion3dRunRecipe): string[] {
  return [
    `--scenario=${recipe.scenario.id}`,
    `--seed=${recipe.seed}`,
    `--seconds=${recipe.seconds}`,
    `--warmup=${recipe.warmupSeconds}`,
    ...RUN_RECIPE_DETAIL_KEYS.flatMap((key) => {
      const argument = RUN_RECIPE_KNOBS[key].argument(recipe)
      return argument === null ? [] : [argument]
    }),
  ]
}
