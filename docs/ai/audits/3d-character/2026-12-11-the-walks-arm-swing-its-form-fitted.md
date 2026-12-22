# The walk's arm swing, its form fitted (2026-12-11)

Issues [231](https://github.com/lschneiderny/airi/issues/231) and [232](https://github.com/lschneiderny/airi/issues/232): with its sizes fitted, the arm still swung like a pendulum with a straight elbow, and it moved slower than a person's. `lab:motion3d walk-arms` now reads the form of each joint's mean stride as well as its size ([lab-tools README](../../../../packages/lab-tools/README.md#the-walks-arms)), and three things in the form were outside the 14 everyday 100STYLE walks. Each is fitted (`WALK_ARM_FIT`, held equal to `fixtures/motion3d/walk-arms-v2.json` by a test):

- **The elbow's bend.** The elbow bent through the front half of the swing and was held straight through the back half. A capture walk's elbow bends by a sinusoid once a stride and one twice a stride, and the styles agree on no further one. The second is fitted as two parts over the first's size, each the styles' median: 0.245 that peaks with the first, and 0.072 that peaks an eighth of a stride before it, so the elbow goes on straightening through the back swing. The whole form scales with the swing, so a stroll's smaller swing keeps it.
- **The clavicle's rise.** The clavicle turned forward and back and did not rise. Capture's rises 1.846 degrees with the forward swing.
- **The chest's nod.** The chest pitches forward with each step, and the arm rode it, so in the world the upper arm bobbed twice a stride. A capture walk's upper arm takes out 0.835 of that pitch.

The mean of the two arms, on the `walk` scenario, seed 1, 60 s, headless, read with the turns left in:

| | Elbow's share of its range above its mean | Elbow's second sinusoid, part in step | Part an eighth of a stride late | Shoulder up, deg | Share of the chest's pitch taken out |
| --- | --- | --- | --- | --- | --- |
| Chisa before | 0.651 | 0.498 | 0.014 | 0.09 | -0.301 |
| Chisa after | 0.618 | 0.271 | -0.068 | 1.54 | 0.570 |
| Ellen before | 0.650 | 0.486 | 0.035 | 0.07 | -0.327 |
| Ellen after | 0.620 | 0.268 | -0.056 | 1.49 | 0.529 |
| Capture, median | 0.585 | 0.245 | -0.072 | 1.85 | 0.835 |
| Capture, P5 to P95 | 0.534 to 0.638 | -0.245 to 0.594 | -1.107 to 0.050 | 0.49 to 4.32 | -0.014 to 1.819 |

The share of the pitch reads under the fit because the reading takes all of the upper arm's motion twice a stride, and the swing has some of its own that runs with the nod. The shoulder's rise reads under the fit because the clavicle's joint limit takes part of it ([issue 252](https://github.com/lschneiderny/airi/issues/252)). Neither was raised by hand.

The second sinusoid was first fitted as the styles' median size at the mean of their lags, 0.347 at 0.02 of a stride early. The styles' second sinusoids peak at different times, so that is a larger one than they share: the walk built on it read 0.636 and 0.639, at the top of capture's range. The two parts' medians are the values nearest the styles' own.

`walk-form` version 11 adds the line `arm-shape`: the elbow's share of its range above its mean and the share of the chest's pitch the upper arm takes out, each inside the capture walks' P5 to P95 over the steady stretches. Its `arm-swing` line also judges the shoulder's rise against the middle half. The walk before the fit fails both lines on both rigs and the fitted walk passes the whole report. The other lines keep their values but two that read the arm: `wrist-lags` reads 33.3 ms on both rigs where it read 8.3 and 16.7 (capture -86.9 to 47.5), and `arm-opposition` reads -0.770 and -0.772 on Chisa where it read -0.787 on both sides, and -0.741 and -0.752 on Ellen where it read -0.758 and -0.769.

The speed did not reach capture, and the size was left as fitted. The upper arm against the chest moves at 18.9 degrees a second on Chisa and 18.6 on Ellen where it moved at 18.2 and 18.0, against a middle half of 19.7 to 46.1. In the world it is slower than before, 21.0 and 21.2 where it moved at 23.2 and 23.5 (22.4 to 47.6), and so is the hand in space, 0.291 and 0.277 leg lengths a second where it moved at 0.318 and 0.302 (0.335 to 0.703): the arm no longer rides the chest's nod, which was motion a person does not make. What is left of the gap is not in the form of the mean stride. The generated walk steps 1.40 times a second against a capture median of 1.57, and it has almost none of the motion that does not repeat from stride to stride, 0.11 of a smooth swing's speed at the upper arm against a capture median of 0.93 ([issue 230](https://github.com/lschneiderny/airi/issues/230)). Of what this change may touch, only a larger swing would close it, and issue 202 fitted the size.

The hips, the trunk, the head, the legs and the feet are bit-identical before and after on both rigs, and so are the `idle` and `speak` scenarios. The fingers move by under 0.09 degrees, because they follow the forearm.

`lab:motion3d gate`, which informs, counts the clavicles as moving again: its two shoulder-to-upper-arm chain lines and, on Ellen, `coverage.arms` and `coverage.core` pass. The bar that read them as still holds the clavicle's turn about its own length, which a rig does not make ([issue 250](https://github.com/lschneiderny/airi/issues/250)); it was left as it is, because the rise fitted from capture puts the clavicles above it.

Worse, or outside the capture walks and not fixed here:

- The forearm now follows the upper arm more closely than a person's. The gate's two upper-arm-to-forearm chain lines passed at 0.67 to 0.71 and fail at 0.95 to 0.97 against an edge of 0.811, and `bilateral.hand.peakCorr` passed and fails on both rigs. The elbow's mean stride is plainer than any capture walk's: 1.113 and 1.111 of a smooth swing's speed against 1.145 to 1.505, where the held half read 1.327 and 1.310 ([issue 251](https://github.com/lschneiderny/airi/issues/251)).
- The upper arm against the chest has more of its range ahead of its mean, 0.583 and 0.575 where it had 0.490 and 0.483, since it now swings against the nod. Capture's P5 to P95 is 0.408 to 0.622 and its median 0.507.
- The clavicle's turn forward is still one sinusoid, 1.001 of a smooth swing's speed against 1.057 to 1.569 (issue 251).
