import type { SpeechOutput, TurnRef } from '@proj-airi/core-agent'
import type { AudioPlayback } from '@proj-airi/pipelines-audio'

import type { useVoiceStore } from '../../stores/voice'

/** The playback and the callbacks of one response, before a provider is chosen for it. */
export type SpeechClipOutput = Omit<SpeechOutput, 'synthesize' | 'stream' | 'language'>

/** What the stage does for its speech output host. Every call is synchronous. */
export interface SpeechOutputStage {
  /** Builds the playback and the callbacks of one response. `userStop` aborts when the user stops the turn. */
  openOutput: (turn: TurnRef, userStop: AbortSignal) => SpeechClipOutput
  /** Adds the speech provider of the turn's character, or a silent one. It runs after the output is built. */
  selectProvider: (turn: TurnRef, output: SpeechClipOutput) => SpeechOutput
}

/** Connects the voice output of one stage. The stage creates one host in its setup and disconnects it on unmount. */
export class SpeechOutputHost {
  constructor(private readonly options: {
    voice: Pick<ReturnType<typeof useVoiceStore>, 'connectOutput'>
    playback: AudioPlayback<AudioNode>
  }) {}

  /**
   * Registers the voice output of this window. Returns the voice store's disconnection, which also cancels every
   * response. The voice store throws when an output is already connected.
   */
  connect(stage: SpeechOutputStage) {
    return this.options.voice.connectOutput((turn, userStop) => stage.selectProvider(turn, stage.openOutput(turn, userStop)), this.options.playback)
  }
}
