import type { LiveAudioSource, PlaybackClip, PlaybackDriver, PlaybackGate, PlayingAudio } from '@proj-airi/pipelines-audio'

import { AudioOutput } from './audio-output'
import { audioNodeSource } from './sources'
import { loadSpeechGate, SpeechGate, speechGateReady } from './speech-gate'

/**
 * Plays owned nodes in a borrowed context. The context clock is the playback clock.
 * Fade completion follows source ended events on that clock.
 *
 * Every clip plays into one mix node, which connects to `destination`. `output` reads that mix and `connect` attaches a
 * node to it, so an observer hears what this playback plays, after the clip fades and before any volume after `destination`.
 * A group's gate (`openGate`) sits between its clips and the mix, so what it keeps silent never reaches an observer.
 */
export class BrowserPlayback implements PlaybackDriver<AudioNode> {
  readonly output: LiveAudioSource
  private readonly mix: GainNode

  constructor(private readonly context: AudioContext, options?: { destination?: AudioNode }) {
    this.mix = context.createGain()
    this.mix.connect(options?.destination ?? context.destination)
    this.output = audioNodeSource(this.mix, context)
    // Loaded now so that a gate can open without waiting when a group starts.
    void loadSpeechGate(context).catch(() => {})
  }

  /**
   * Opens a gate for one group, between its clips and the mix; see `SpeechGate`. Undefined while the gate's worklet is
   * not loaded: the group then plays without one rather than wait.
   */
  openGate(): SpeechGate | undefined {
    return speechGateReady(this.context) ? new SpeechGate(this.context, this.mix) : undefined
  }

  connect(node: AudioNode) {
    this.mix.connect(node)
    return () => {
      try {
        this.mix.disconnect(node)
      }
      catch {
        // The node already left the graph, for example because its context closed.
      }
    }
  }

  nowMs() {
    return this.context.currentTime * 1000
  }

  play(clip: PlaybackClip, gate?: PlaybackGate<AudioNode>): PlayingAudio {
    return new AudioOutput(this.context, clip.audio, gate?.node ?? this.mix, { startAtMs: clip.startAtMs, onStart: clip.onStart, onReady: clip.onReady, maxLeadMs: clip.maxLeadMs, gate })
  }
}
