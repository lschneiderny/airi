# Authored pauses in streamed speech (2026-12-20)

[Issue 481](https://github.com/lschneiderny/airi/issues/481): a streaming provider received a whole reply as one text input, and its audio parts played back to back, so `<|DELAY 1|>` between two sentences left no silence. In the controlled replay of issue 376 on a4819f0e3, two sentences with 3.35 s of audio spanned 4.35 s in all four buffered runs and 3.35 s in all eight streamed runs.

`SpeechStream` now gives the provider each run of text between BREAK and DELAY pauses as its own input, so no audio part can span a pause, whatever parts the provider returns and whether or not they carry text. The first call starts with the speech, and each later one when the first text to speak after its pause is released, so it synthesizes while earlier audio still plays and a pause at the end starts none. A provider that ends its input early fails the speech, as before. The first part after a pause waits that pause after the end of the audio before it on the playback clock. Before any audio, a pause counts from when it was written, as in the buffered pipeline. Pauses around text that returned no audio add up. Other controls still arrive with the text. A pause after the last text is not held: the producer settles when its audio ends. Only a later producer of the same response could follow it, and the app opens one producer per response. No shipping provider streams.

The live runs replayed the same turns in the running app on Linux, in a KWin session of `pnpm qa:display` with a private audio sink: the development MMD rig and AvatarSample A, standing and walking toward the cursor. A controlled provider replaced only synthesis: it decoded the replay voice and returned 100 ms PCM blocks. The split variant returned one part per sentence of its input. The merged variant returned its whole input as one part without text. Everything after the provider, including the response, the playback, the speech acting, the captions, and the lips, was the app's own code. Each scheduled buffer was logged on the Web Audio clock. A Stop was pressed through the floating chat's Stop button 400 ms into the pause of a second pause turn, and the sink was recorded.

These are measurements from the earlier live replay, before the final changes to listener cleanup. The 12 saved runs cover both rigs standing and walking, with buffered, split and merged input. The pre-fix comparison uses the original replay above.

| Audio clock | Buffered | Streamed before | Streamed after, split | Streamed after, merged |
| --- | --- | --- | --- | --- |
| Span of the pause turn, 3.35 s of audio | 4.35 s | 3.35 s | 4.35 s | 4.35–4.363 s |
| Silence of a written 1 s DELAY | 1000.0 ms | none | 1000.0 ms | 1000.0 ms |
| Largest gap in the turn without a pause | none | no gap of 20 ms or more reported | 17.3 ms | none |

All 12 runs kept the full second of silence. Every walking pause began while the character was turning or walking. The first report grouped buffers less than 20 ms apart. Comparing each buffer's scheduled start with the preceding buffer's end gives the following details.

- With merged input on MMD while walking, two 6.7 ms gaps within the speech brought the total span to 4.363 s. With split input on the same walk, the control turn without a written pause had about 141 ms of gaps in total. The longest single gap was 17.3 ms. The other 11 control turns had no gaps.
- The first buffer took at most 150 ms of preparation. The buffer after the pause took none.
- The caption after the pause appeared 24 to 52 ms after output began on MMD and 26 to 30 ms before output began on VRM, with about 25 ms of output latency. The merged provider returned no text, so it showed no captions.
- The second sentence's stresses use its scheduled start on the playback clock. Its start notice sets speaking state and starts mouth movement.
- Stopping during the pause kept the following speech silent. The recorded output measured zero RMS from 0.3 to 3 seconds after Stop, and no caption followed. The next turn spoke in all 12 runs. Two streamed MMD walking runs had gaps of up to 6.7 ms in that next turn.

The final listener changes were tested with the response and playback code. The live replay ran on KDE only. The owner has not listened to the takes.
