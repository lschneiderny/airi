import type { MindStageHandle } from '@proj-airi/character-mind'
import type { BodyDirectorInput } from '@proj-airi/motion-driver-humanoid/director'
import type { MMDNaturalAdapter } from '@proj-airi/stage-ui-mmd/composables/mmd/natural/adapter'
import type { StagePerformanceScene } from '@proj-airi/stage-ui/composables/performance/use-stage-performance-conductor'

import type { Motion3dCueStage } from './cues'

import { CharacterMind, MindHost } from '@proj-airi/character-mind'
import { deriveSeed } from '@proj-airi/motion-driver-natural/random'
import { defaultExpressionPerformanceSettings } from '@proj-airi/stage-shared/expression-performance'
import { MMD_NATURAL_CAPABILITIES } from '@proj-airi/stage-ui-mmd/composables/mmd/natural/adapter'
import { MMDAttendInbox } from '@proj-airi/stage-ui-mmd/composables/mmd/stance'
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
 * every intent through its one dispatch (`perform`). The headless MMD Natural adapter and the body director's inputs
 * are the conductor's scene. Attaching the stage declares its capabilities to the mind and seeds it; a scenario with
 * `music` then tells the mind music plays before the first frame, a stimulus that draws nothing.
 *
 * The scene differs from the app's MMD scene only where the run has no such part: no expression files, hold, speech,
 * or mood seed (a run starts at rest), and no refractory (the run requests no clip or tool, so the mind arms none).
 * The idle wake waits on the motion clock: call `wakeDue` before each frame.
 */
export class Motion3dStage implements Motion3dCueStage {
  readonly mind: CharacterMind
  readonly conductor: StagePerformanceConductor
  private wake: { atMs: number, fire: () => void } | null = null
  private bodyAway = false
  private mindSettled = false
  private petHand: { x: number, y: number } | null = null
  private readonly attendInbox = new MMDAttendInbox()

  constructor(options: Motion3dStageOptions) {
    const { natural, clock } = options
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
      setEmotion: episode => natural.impulse(episode),
      applySlots: () => {},
      // The runner applies no hold: Natural's input names none.
      applyHolds: () => {},
      onSpeech: () => {},
      setMuted: () => {},
      // As the MMD scene performs it, with the pet hand of the cue in place of the classifier's.
      reactToTouch: (intent) => {
        if (intent.gesture === 'poke')
          natural.poke(intent.region, intent.point, intent.surprise)
        else
          natural.setPet(intent.phase === 'start' ? this.petHand : null)
      },
      attend: intent => this.attendInbox.receive(intent),
      setAway: (away) => {
        this.bodyAway = away
      },
      setSettled: (settled) => {
        this.mindSettled = settled
        natural.settle(settled)
      },
      natural: () => natural.natural,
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
    this.petHand = hand && { ...hand }
  }

  /** The mind's presence answer, which the body director reads as `away`. */
  get away(): boolean {
    return this.bodyAway
  }

  /** The mind's settle, which the body director realises as she sits or rests. */
  get settled(): boolean {
    return this.mindSettled
  }

  /** The director's attend input for the frame at `directorMs`: a window the mind asked for opens on this frame's clock. */
  attend(directorMs: number): BodyDirectorInput['attend'] {
    return this.attendInbox.atFrame(directorMs)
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
