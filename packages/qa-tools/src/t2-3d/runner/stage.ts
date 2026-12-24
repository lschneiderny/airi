import type { MindStageHandle } from '@proj-airi/character-mind'
import type { MMDNaturalAdapter } from '@proj-airi/stage-ui-mmd/composables/mmd/natural/adapter'
import type { StagePerformanceScene } from '@proj-airi/stage-ui/composables/performance/use-stage-performance-conductor'

import type { Motion3dCueStage } from './cues'

import { CharacterMind, MindHost } from '@proj-airi/character-mind'
import { deriveSeed } from '@proj-airi/motion-driver-natural/random'
import { defaultExpressionPerformanceSettings } from '@proj-airi/stage-shared/expression-performance'
import { MMD_NATURAL_CAPABILITIES } from '@proj-airi/stage-ui-mmd/composables/mmd/natural/adapter'
import { MMDStagePerformer } from '@proj-airi/stage-ui-mmd/composables/mmd/stage-performer'
import { StagePerformanceConductor } from '@proj-airi/stage-ui/composables/performance/use-stage-performance-conductor'

/** The layer of the run's seed that seeds the mind. */
const mindSeedLayer = 0x6D696E64

/** The deadline timers the conductor arms serve only the decider's slot commands, which the run's face drops. */
const unarmed = setTimeout(() => {}, 0)
clearTimeout(unarmed)

export interface Motion3dStageOptions {
  /** The run's seed, whose mind layer seeds the mind. */
  seed: number
  /** Whether the mind hears music for the whole run. */
  music: boolean
  natural: MMDNaturalAdapter
  /** The motion clock in seconds; the mind reads it in milliseconds. */
  clock: () => number
}

/**
 * The run's stage, hosted as the app hosts its MMD stage: one character mind on the motion clock, lent this stage
 * through `MindHost`, and the app's `StagePerformanceConductor`, which steps the mind for every stimulus and performs
 * every intent through its one dispatch (`perform`). The conductor's scene is the scene's own `MMDStagePerformer`,
 * which keeps the mind's answers and steps the director, the Natural adapter and the body each frame. Attaching the
 * stage declares its capabilities to the mind and seeds it; a scenario with `music` then tells the mind music plays
 * before the first frame, a stimulus that draws nothing.
 *
 * The scene differs from the app's MMD scene where the run has no such part: no expression files, no clips the mind
 * can ask for, and no speech turns (a voice cue drives Natural's voice input, not the conductor's speech events). The
 * run also feeds the stage assembly seven inputs differently from the app, each marked with its issue 649 number in
 * `run.ts`: library travel, the look-target channel, the performance settings and library style, the idle drive,
 * `travelGuarded`, the claim clip, and the director seed.
 * It holds the emotion the mind decides, starts from the mind's mood, and stamps its refractories. The idle wake waits
 * on the motion clock: call `wakeDue` before each frame.
 */
export class Motion3dStage implements Motion3dCueStage {
  readonly mind: CharacterMind
  readonly conductor: StagePerformanceConductor
  /** What the run performs, as the app's MMD scene performs it. */
  readonly performer = new MMDStagePerformer()
  private wake: { atMs: number, fire: () => void } | null = null

  constructor(options: Motion3dStageOptions) {
    const { natural, clock } = options
    const performer = this.performer
    performer.attachNatural(natural)
    this.mind = new CharacterMind({ seed: deriveSeed(options.seed, mindSeedLayer), clock: () => clock() * 1000 })
    const host = new MindHost(this.mind, (atMs, fire) => {
      const armed = { atMs, fire }
      this.wake = armed
      return () => {
        if (this.wake === armed)
          this.wake = null
      }
    })
    const scene: StagePerformanceScene = {
      setEmotion: episode => performer.setEmotion(episode),
      // The run has no expression files, so the decider's slot picks show nothing.
      applySlots: () => {},
      applyHolds: (commands, now) => performer.applyHolds(commands, now),
      onSpeech: (event, turnId, now) => performer.onSpeech(event, turnId, now),
      setMuted: muted => performer.setMuted(muted),
      seedMood: level => performer.seedMood(level),
      // As the MMD scene performs it, with the pet hand of the cue in place of the classifier's.
      reactToTouch: intent => performer.reactToTouch(intent),
      attend: intent => performer.attend(intent),
      setAway: away => performer.setAway(away),
      setRefractory: remaining => performer.setRefractory(remaining),
      setSettled: settled => performer.setSettled(settled),
      natural: () => performer.natural?.natural,
    }
    let handle: MindStageHandle | undefined
    this.conductor = new StagePerformanceConductor({
      scene: () => scene,
      capabilities: () => MMD_NATURAL_CAPABILITIES,
      settings: () => defaultExpressionPerformanceSettings,
      catalog: () => [],
      mind: this.mind,
      mindStage: () => handle,
      seed: options.seed,
      clock,
      timers: { setTimeout: () => unarmed, clearTimeout: () => {} },
    })
    handle = host.attach({
      capabilities: () => MMD_NATURAL_CAPABILITIES,
      perform: intent => this.conductor.perform(intent),
      seed: seed => this.conductor.applySeed(seed),
    })
    natural.onIdleReports(reports => this.conductor.idleReport(reports))
    natural.onCursorReports(reports => this.conductor.cursor(reports))
    if (options.music)
      this.mind.receive({ kind: 'music', playing: true })
  }

  /** Holds the hand of a pet cue; Natural gets it only while the mind grants the pet. */
  holdPet(hand: { x: number, y: number } | null): void {
    this.performer.holdPet(hand)
  }

  /** Sends the idle wake when the motion clock reached it. */
  wakeDue(nowMs: number): void {
    if (this.wake === null || this.wake.atMs > nowMs)
      return
    const due = this.wake
    this.wake = null
    due.fire()
  }
}
