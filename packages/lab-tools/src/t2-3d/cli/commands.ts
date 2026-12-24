import type { Motion3dCliContext } from '../../../bin/motion3d'

interface LoadedCommand {
  readonly usage: string
  readonly run: (args: string[], context: Motion3dCliContext) => Promise<number>
}

export interface Motion3dCommand {
  /** One line for the command list. It says which question the command answers. */
  readonly summary: string
  /** The file under `docs/motion3d/` that explains the results. */
  readonly doc: string
  readonly load: () => Promise<LoadedCommand>
  /** A `motion3d-matrix` file may name it as a report command. */
  readonly matrix?: true
  /** A `motion3d-inject-labels` case may score it: a single-run command that reads only `trace.json` and `summary.json`, so an edited copy needs no other report first. */
  readonly inject?: true
  /** It measures and records no verdict, so `--json` is refused before a recorder exists. */
  readonly noVerdict?: true
}

/** The criterion reports `report <topic>` runs; each topic keeps its own report version and verdict name. */
export const reportTopics: Readonly<Record<string, Motion3dCommand>> = {
  'gaze-order': {
    summary: 'Whether eyes, head and chest start a gaze shift in that order',
    doc: 'gaze-order.md',
    load: async () => import('./gaze-order').then(m => ({ usage: m.usage, run: m.gazeOrderMotion3d })),
    matrix: true,
    inject: true,
  },
  'gesture-timing': {
    summary: 'Speech gestures against stress timing, trunk motion and the idle run',
    doc: 'gesture-timing.md',
    load: async () => import('./gesture-timing').then(m => ({ usage: m.usage, run: m.gestureTimingMotion3d })),
    matrix: true,
  },
  'emotion-table': {
    summary: 'How far each emotion\'s posture stands from neutral and placebo',
    doc: 'emotion-reports.md',
    load: async () => import('./emotion-table').then(m => ({ usage: m.usage, run: m.emotionTableMotion3d })),
    matrix: true,
  },
  'cue-body': {
    summary: 'Whether each cue kind moves the body',
    doc: 'emotion-reports.md',
    load: async () => import('./cue-body').then(m => ({ usage: m.usage, run: m.cueBodyMotion3d })),
    matrix: true,
  },
  'ownership': {
    summary: 'Whether a gesture gives the arms up to a clip and takes them back',
    doc: 'ownership.md',
    load: async () => import('./ownership').then(m => ({ usage: m.usage, run: m.ownershipMotion3d })),
    matrix: true,
  },
  'turn': {
    summary: 'One rendered chat turn: stroke in speech, posture after the cue',
    doc: 'reports.md',
    load: async () => import('./turn').then(m => ({ usage: m.usage, run: m.turnMotion3d })),
    matrix: true,
  },
  'pops': {
    summary: 'One-frame velocity spikes and steps on the upper body',
    doc: 'pops.md',
    load: async () => import('./pops').then(m => ({ usage: m.usage, run: m.popsMotion3d })),
    matrix: true,
    inject: true,
  },
  'idle-acts': {
    summary: 'Idle acts against the same run with acts off',
    doc: 'idle-acts.md',
    load: async () => import('./idle-acts').then(m => ({ usage: m.usage, run: m.idleActsMotion3d })),
    matrix: true,
  },
  'walk-form': {
    summary: 'Steps, feet, arms, head and pace of a walk',
    doc: 'walk-form.md',
    load: async () => import('./walk-form').then(m => ({ usage: m.usage, run: m.walkFormMotion3d })),
    matrix: true,
    inject: true,
  },
  'walk-style': {
    summary: 'Measures of a walk\'s style, without a verdict',
    doc: 'walk-style.md',
    load: async () => import('./walk-style').then(m => ({ usage: m.usage, run: m.walkStyleMotion3d })),
    noVerdict: true,
  },
  'rest': {
    summary: 'Rest, doze and return of a sleepy run',
    doc: 'rest.md',
    load: async () => import('./rest').then(m => ({ usage: m.usage, run: m.restMotion3d })),
    matrix: true,
    inject: true,
  },
  // Not a matrix report; issue #602 asks whether it should be one.
  'talk-form': {
    summary: 'A talking body against 30 speakers',
    doc: 'talk-form.md',
    load: async () => import('./talk-form').then(m => ({ usage: m.usage, run: m.talkFormMotion3d })),
    inject: true,
  },
}

export const commands: Readonly<Record<string, Motion3dCommand>> = {
  'gate': {
    summary: 'Judge runs against the frozen human-reference bands',
    doc: 'gate.md',
    load: async () => import('./gate').then(m => ({ usage: m.usage, run: m.gateMotion3d })),
    matrix: true,
    inject: true,
  },
  'reference': {
    summary: 'Fit the gate\'s reference bands from capture',
    doc: 'reference-bands.md',
    load: async () => import('./reference').then(m => ({ usage: m.usage, run: m.referenceMotion3d })),
  },
  'verdicts': {
    summary: 'Print and filter the verdict files that --json writes',
    doc: 'verdicts.md',
    load: async () => import('./verdicts').then(m => ({ usage: m.usage, run: m.verdictsMotion3d })),
  },
  'matrix': {
    summary: 'Run a scenario x seed x rig matrix and its reports at one commit',
    doc: 'matrix.md',
    load: async () => import('./matrix').then(m => ({ usage: m.usage, run: m.matrixMotion3d })),
  },
  'inject': {
    summary: 'Score labelled fault cases against a report',
    doc: 'inject.md',
    load: async () => import('./inject').then(m => ({ usage: m.usage, run: m.injectMotion3d })),
  },
  'frames': {
    summary: 'Draw stills of a stored run',
    doc: 'frames.md',
    load: async () => import('./frames').then(m => ({ usage: m.usage, run: m.framesMotion3d })),
  },
  'clip': {
    summary: 'Draw a stored run, or two side by side, as video',
    doc: 'clip.md',
    load: async () => import('./clip').then(m => ({ usage: m.usage, run: m.clipMotion3d })),
  },
  'vmd': {
    summary: 'Export a run\'s body motion as a VMD file',
    doc: 'vmd.md',
    load: async () => import('./vmd').then(m => ({ usage: m.usage, run: m.vmdMotion3d })),
  },
  'hands': {
    summary: 'Draw one rig\'s hands without a run',
    doc: 'hands.md',
    load: async () => import('./hands').then(m => ({ usage: m.usage, run: m.handsMotion3d })),
  },
  'trial': {
    summary: 'Play the motion library on MMD and VRM rigs, and measure the feet',
    doc: 'library-trial.md',
    load: async () => import('./trial').then(m => ({ usage: m.usage, run: m.trialMotion3d })),
  },
  'review': {
    summary: 'Make and read scenes and fix reviews for the motion review site',
    doc: 'review.md',
    load: async () => import('./review').then(m => ({ usage: m.usage, run: m.reviewMotion3d })),
  },
  'realism': {
    summary: 'Rank a run against human motion of its class',
    doc: 'realism.md',
    load: async () => import('./realism').then(m => ({ usage: m.usage, run: m.realismMotion3d })),
  },
  'fingers': {
    summary: 'Finger motion beside glove capture',
    doc: 'fingers.md',
    load: async () => import('./fingers').then(m => ({ usage: m.usage, run: m.fingersMotion3d })),
  },
  'gesture-model': {
    summary: 'Dataset and readings for a learned gesture generator',
    doc: 'gesture-model.md',
    load: async () => import('./gesture-model').then(m => ({ usage: m.usage, run: m.gestureModelMotion3d })),
  },
  'captured': {
    summary: 'Build a captured motion library from capture takes',
    doc: 'captured-library.md',
    load: async () => import('./captured').then(m => ({ usage: m.usage, run: m.capturedMotion3d })),
  },
  'walk-head': {
    summary: 'Fit the head bands of walk-form',
    doc: 'walk-head.md',
    load: async () => import('./walk-head').then(m => ({ usage: m.usage, run: m.walkHeadMotion3d })),
  },
  'walk-pitch': {
    summary: 'Fit or read how trunk, neck and head pitch with each step',
    doc: 'walk-pitch.md',
    load: async () => import('./walk-pitch').then(m => ({ usage: m.usage, run: m.walkPitchMotion3d })),
  },
  'walk-travel': {
    summary: 'Fit or read the pelvis\'s travel with each step',
    doc: 'walk-travel.md',
    load: async () => import('./walk-travel').then(m => ({ usage: m.usage, run: m.walkTravelMotion3d })),
  },
  'walk-arms': {
    summary: 'Fit or read the arm swing',
    doc: 'walk-arms.md',
    load: async () => import('./walk-arms').then(m => ({ usage: m.usage, run: m.walkArmsMotion3d })),
  },
  'walk-legs': {
    summary: 'Fit or read leg reach and toe-up',
    doc: 'walk-legs.md',
    load: async () => import('./walk-legs').then(m => ({ usage: m.usage, run: m.walkLegsMotion3d })),
  },
  'walk-strides': {
    summary: 'Fit or read how strides differ from each other',
    doc: 'walk-strides.md',
    load: async () => import('./walk-strides').then(m => ({ usage: m.usage, run: m.walkStridesMotion3d })),
  },
  'walk-hands': {
    summary: 'Fit or read the walking and hanging hand',
    doc: 'walk-hands.md',
    load: async () => import('./walk-hands').then(m => ({ usage: m.usage, run: m.walkHandsMotion3d })),
  },
  'talk': {
    summary: 'Fit the talking body and its voice from capture',
    doc: 'talk.md',
    load: async () => import('./talk').then(m => ({ usage: m.usage, run: m.talkMotion3d })),
  },
  'stand': {
    summary: 'Fit or read a stand against standing people',
    doc: 'stand.md',
    load: async () => import('./stand').then(m => ({ usage: m.usage, run: m.standMotion3d })),
  },
  'physics-reference': {
    summary: 'Secondary solver against a numerical reference',
    doc: 'physics-reference.md',
    load: async () => import('./physics-reference').then(m => ({ usage: m.usage, run: m.physicsReferenceMotion3d })),
  },
  'secondary-stress': {
    summary: 'Secondary solver through hard movements on synthetic rigs',
    doc: 'secondary-stress.md',
    load: async () => import('./secondary-stress').then(m => ({ usage: m.usage, run: m.secondaryStressMotion3d })),
  },
  'secondary-settings': {
    summary: 'Secondary solver settings side by side',
    doc: 'secondary-settings.md',
    load: async () => import('./secondary-settings').then(m => ({ usage: m.usage, run: m.secondarySettingsMotion3d })),
  },
  'secondary-profile': {
    summary: 'Time and count the secondary solver\'s work on one rig',
    doc: 'secondary-profile.md',
    load: async () => import('./secondary-profile').then(m => ({ usage: m.usage, run: m.secondaryProfileMotion3d })),
  },
  'secondary-gap': {
    summary: 'Trace the substeps around a crossing between samples',
    doc: 'secondary-gap.md',
    load: async () => import('./secondary-gap').then(m => ({ usage: m.usage, run: m.secondaryGapMotion3d })),
  },
  'secondary-sweep': {
    summary: 'Sweep a run for contacts between solver tests',
    doc: 'secondary-sweep.md',
    load: async () => import('./secondary-sweep').then(m => ({ usage: m.usage, run: m.secondarySweepMotion3d })),
  },
}

/** The command names whose row sets `flag`: `gate` first, then the report topics in table order. */
function flagged(flag: 'matrix' | 'inject'): readonly string[] {
  return [...Object.entries(commands), ...Object.entries(reportTopics)].filter(([, row]) => row[flag]).map(([name]) => name)
}

/** `gate` and the report topics a `motion3d-matrix` file may name. */
export const matrixCommands = flagged('matrix')
/** `gate` and the report topics a `motion3d-inject-labels` case may score. */
export const injectCommands = flagged('inject')

function list(entries: readonly (readonly [string, string])[]): string {
  const width = Math.max(...entries.map(([name]) => name.length))
  return entries.map(([name, summary]) => `  ${name.padEnd(width)}  ${summary}`).join('\n')
}

function summaries(entries: Readonly<Record<string, Motion3dCommand>>) {
  return Object.entries(entries).map(([name, { summary }]) => [name, summary] as const)
}

export const commandList = [
  'Usage: lab:motion3d <command> [arguments] [--json <verdict file>]',
  '',
  list([...summaries(commands), ['report <topic>', 'Judge or measure one topic of a run; `report --help` lists the topics']]),
  '',
  '`<command> --help` prints its arguments and the doc that explains its results.',
  'Runs, diffs, and affected checks are qa:motion3d commands.',
].join('\n')

export const topicList = [
  'Usage: lab:motion3d report <topic> <run directory>... [--json <verdict file>]',
  '',
  list(summaries(reportTopics)),
  '',
  '`report <topic> --help` prints its arguments and the doc that explains its results.',
].join('\n')

/** Finds the command that `argv` names, and the arguments left for it. */
export function findCommand(argv: readonly string[]): { command: Motion3dCommand, args: string[] } | undefined {
  const [name, ...args] = argv
  const [entries, key, rest] = name === 'report' ? [reportTopics, args[0], args.slice(1)] : [commands, name, args]
  return key !== undefined && Object.hasOwn(entries, key) ? { command: entries[key], args: rest } : undefined
}

/** The text `--help` prints for `argv`, or undefined when `argv` does not ask for help. */
export async function helpFor(argv: readonly string[]): Promise<string | undefined> {
  if (!argv.includes('--help'))
    return undefined
  const found = findCommand(argv)
  if (!found)
    return argv[0] === 'report' ? topicList : commandList
  const { usage } = await found.command.load()
  return `${usage.startsWith('Usage: ') ? usage : `Usage: ${usage}`}\n\n${found.command.summary}.\nResults explained in packages/lab-tools/docs/motion3d/${found.command.doc}`
}
