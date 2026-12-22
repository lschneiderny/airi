# Speech timing (2026-12-18)

Issue 372 moves speech acting to the library. Playback now reports a clip's start when its first sample is audible on the audio clock, so captions, the speaking state and lip sync start with the sound. Each decoded buffer is read for stresses before it is scheduled, streamed blocks in order, and the stresses reach the body on the playback clock. When a turn's first stress comes sooner than its beat can prepare, the opening buffer waits for the rest of that preparation: at most 150 ms, once per turn, less the time decoding took; a missing or weak stress adds nothing, and later clips never wait. A clip stopped during its lead-in is withdrawn without a start or a caption, and its prepared beat eases out from where it is, short of its stroke. The library adds beats with either hand, smaller quick beats and a two-handed offer: the hips shift first, the ribs follow, and the hand strokes on the stress. On MMD the library acts speech while it holds her standing, so speech no longer hands her back to the generated body; while she walks the generated body keeps speech. VRM Natural acts speech the same way.

`pnpm lab:motion3d trial --scene performance --speech phrases|retimed|interrupted|late`, seed 1, on the development MMD rig with AvatarSample A and on the untuned MMD and VRM 0.x imports, passed every check on all four bodies, and `--repeat` reproduced every bone transform:

| Take | Result |
| --- | --- |
| Three phrases, ten stresses | Ten beats, each stroke on its stress within a frame. For beats from a hand at rest, the hips began 310 to 330 ms before the stroke, the ribs 207 to 270 ms and the hand 150 to 180 ms |
| Retimed while the second phrase's first beat prepared | That beat moved 120 ms and struck on its new stress; the other strokes stayed on theirs |
| Interrupted at 22 s | The offer that was preparing was withdrawn before its stroke; the six stresses left were dropped |
| Opening stress 0.12 s in, last phrase's stresses 0.15 s ahead | Lead-in 150 ms; the opening beat and the late beat left out 130 and 103 ms of preparation and struck on their stresses |

In the running app on Linux (development MMD rig and AvatarSample A, Natural, replay speech that now hums one syllable a word), a turn while the library held her asked for the 150 ms lead-in, and the TTS start notification came 163 to 170 ms after the buffer was ready (elapsed time to the notification; the first audible sample was not measured in that run; see [the issue 376 verification](2026-12-19-integrated-verification-on-kde-wayland-and-macos.md)); the turn's later buffers asked for none. On MMD a turn sent within two seconds of the model loading asked for none, because the library had not yet taken her standing, and neither does a turn that opens while a beat still plays. The beats played clear of the face and body on both renderers, and both returned to their rest.

| `qa:motion3d clearance`, speak, seed 1, 40 s, share of frames with an arm through the clothes, before with the locked-garment guard | Before | After |
| --- | --- | --- |
| Development rig with a coat | 13.5% (deep 13.5%) | 2.8% (deep 2.5%) |
| Untuned dress | 0.7% | 0.2% |
| Swimsuit | 2.3% (deep 1.3%) | 0.2% |
| Another long coat | 24.1% | 3.5% |

Open: the owner has not watched the takes. On MMD the library plays fewer gestures than the generated phrases did: it beats only stresses of strength 0.3 or more, 0.6 s apart, and the headless runner gives no lead-in, so an utterance that opens on a stress skips it. On VRM the offer's peak, palms raised, reads like a shrug; on MMD it raises both fists to shoulder height. A stop during the lead-in is proven by the audio and response tests, not in the running app. The untuned imports ran in the trial only.
