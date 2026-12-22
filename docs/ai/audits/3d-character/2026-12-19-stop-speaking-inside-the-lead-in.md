# Stop speaking inside the lead-in (2026-12-19)

[Issue 457](https://github.com/lschneiderny/airi/issues/457): on MMD a Stop pressed in the last 40 ms of the lead-in still let the opening through. The probe pressed the real Stop button in the floating chat at set offsets, in the running app on Linux (`pnpm qa:display` with a private audio sink), and recorded the sink. It logged the input, the bus messages, the gate's decision on the audio clock, the fade, the caption messages and the MMD library act. In its last runs it also recorded the stage and the chat window: the face as screenshots every 35 ms on VRM and every 135 ms on MMD, the whole stage and the chat at the screencast rate, and the caption channel's text drawn into the chat window, because the caption window opens only from the tray.

Each time is in ms from the first sample of the turn, on one of these clocks:

- **Render:** when the audio thread renders the first sample, estimated as the wall time of the `start` call plus the scheduled lead. The estimate is good to about 10 ms: a stop posted 8.4 ms after it on VRM still reached the gate 0.7 ms before the sample.
- **Gate:** the gate's own decision, the audio clock when it took a withdrawal or passed audio, minus the scheduled time of the first sample. This clock decides whether a stop came before render. It is good to one render quantum, 2.7 ms.
- **Output:** when the first sample leaves the device, predicted from `getOutputTimestamp` and checked against the recording on the turns that played. The output came 29 to 43 ms after render in these runs. The recording and the prediction agree within 0.2 to 13.5 ms in a run; that spread is the output calibration, not an uncertainty of the render clock.
- **Input** is the pointer-down event's timestamp. **Receipt** is when the chat page ran its handler, and **post** is when the stop left the chat window. The probe's dispatch time is when CDP sent the click. It is the trigger, not a threshold: the browser stamped the event 2 to 25 ms after it.

The cause was the main thread of the stage. On MMD it renders at 30 fps and is busy for most of each frame, so every message to the page waits about 32 ms for its turn; with no model or on VRM it waits 0.1 ms. The stop took two such deliveries, a lookup of the turns and then the interrupt, so input to stop on MMD took 33 to 113 ms. Inputs 69 ms or more before the first sample's output were silent, and inputs 38.9 and 10.9 ms before it played 109 and 123 ms of sound with a caption.

The stop now takes one delivery, and a worker receives it, off the page's main thread. The worker is the only one that picks turns: the first time it hears a request, from the bus or from the page, it fixes that request's turns as they stand and withdraws each one's playback gate. The page answers the bus and interrupts the turns the worker returns. It uses its own list only when there is no worker or the worker fails. Each delivery of a stop carries its own request id, so a retry is a new choice, and a turn that opens after the worker fixed a request's turns is never stopped by that request.

A gate is an AudioWorklet node between one response's clips and the playback mix, so it runs on the audio thread. While none of the response has passed it, a withdrawal silences it for good, and the clip announces its start, caption, speaking state and lip input only once its gate has passed audio. Once audio has passed, a withdrawal changes nothing, and the page's stop fades it over 100 ms as before. A gate cannot recall samples it has already passed, so a stop that reaches it after render always fades. A stop reaches only the gates of the turns it names, so a stale message cannot mute the next turn.

| Before the change, MMD standing | Main (two deliveries) | One delivery, no gate |
| --- | --- | --- |
| Input to stop at the playback | 33 to 113 | 8 to 37 |
| Inputs before output that still sounded | -38.9 and -10.9 (109 and 123 ms of sound) | -13.6 (93 ms of sound) |

At the final revision, pre-render stops on every rig and gait were silent, with no caption and no visible mouth movement:

| Rig, gait, trial | Input / post, render clock | Input, output clock | Gate | Result |
| --- | --- | --- | --- | --- |
| MMD standing, stop | -37.6 / -35.1 | -80.0 | withdrawn -32.7 | silent, no caption, mouth closed |
| MMD standing, stop | -8.9 / -6.4 | -44.5 | withdrawn -0.7 | silent, no caption, mouth closed |
| MMD standing, new message | post -17.9 | | withdrawn -22.0 | old turn silent; the new turn played at +2471 with its caption |
| MMD standing, stop | +22.2 / +24.6 | -13.9 | audible -0.7 | samples already rendered: 178 ms of sound, 100 ms fade |
| VRM standing, stop | -26.3 / -21.1 | -56.6 | withdrawn -22.0 | silent, no caption, mouth closed |
| VRM standing, stop | +1.2 / +8.4 | -40.0 | withdrawn -0.7 | silent, no caption, mouth closed: before render on the gate clock |
| VRM standing, new message | post -18.8 | | withdrawn -11.3 | old turn silent; the new turn played at +287 |
| VRM standing, stop | +32.2 / +33.6 | +3.5 | audible -0.7 | rendered: 124 ms of sound, 100 ms fade |
| VRM walking, stop | -9.9 / -7.8 | -45.1 | withdrawn -0.7 | silent, no caption |
| VRM stopping a walk, new message | post -19.6 | | withdrawn -22.0 | old turn silent; the new turn played at +223 |
| VRM walking, stop | +37.1 / +39.3 | -5.2 | audible -0.7 | rendered: 134 ms of sound, 100 ms fade |
| MMD walking, stop | +23.1 / +26.0 | | audible 0.0 | no lead-in; 100 ms fade |

A second MMD standing and VRM standing run gave the same results, with stops at -37.7, -9.6, -27.1 and -6.3 ms all silent. MMD walking had no lead-in on 19 turns, because the library does not act her while the generated body carries the walk, so there is no window before the first sample; stops at +23 and +62 ms and a new message at +20 ms faded over 100 ms. Before the final revision the same gate kept every MMD standing input from -97.5 to +1.6 ms silent.

What the screen showed, from the recorded frames:

- **Mouth:** on the played turns it opened from about +140 ms on both rigs and moved until the clip ended. On every cancelled turn it stayed closed.
- **Caption:** on the played turns the caption channel carried the text from +1 to +53 ms. On cancelled turns it carried none.
- **Gesture:** on MMD the lead-in beat that started before the stop (-119 to -15 ms) cleared by +113 to +223 ms, and no later beat played; a played turn went on to beats at +576 and +1380 ms. On VRM a cancelled turn kept its arms at rest, apart from a small lift from the lead-in at +88 to +188 ms; a played turn raised an arm at +95 ms and gestured again at +800 ms.

In one MMD run, recording the face slowed the chat window. A click sent 40.9 ms before render was stamped 16 ms before it, and the page ran its handler 7 ms after render. The stop reached the gate after render, so the clip faded after 162 ms of sound, like any stop after render. The gate cannot help when the chat window itself receives the input late. That run's numbers are not in the table.

The audio package's browser tests check the gate on a real Web Audio clock at 48 kHz, recording every output sample:

- A gate withdrawn before the first sample stays silent while the main thread is held 40 ms past it, for buffered and streamed clips. Every sample before a later marker clip is exactly zero.
- A gate withdrawn after audio fades and announces the clip.
- A withdrawal on a settled group leaves the next group alone.

Open, found here and not caused by this change: on MMD a turn's first sound comes 1.1 to 2.2 s after the send, against 0.1 to 0.3 s on VRM, on main as well. Checked on Linux KDE only; macOS is not checked.
