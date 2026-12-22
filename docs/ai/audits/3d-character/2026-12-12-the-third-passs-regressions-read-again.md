# The third pass's regressions, read again (2026-12-12)

The third pass ([PR 295](https://github.com/lschneiderny/airi/pull/295)) left three readings off capture: a closing step judged as a full step ([issue 293](https://github.com/lschneiderny/airi/issues/293)), the upper arm and forearm moving in lockstep ([issue 294](https://github.com/lschneiderny/airi/issues/294)), and the pelvis travel's change counting the stride's pace twice ([issue 292](https://github.com/lschneiderny/airi/issues/292)).

- **The closing step.** `walk-form` v15 reads a step's reach along her facing and still finds the step along the path. In the capture walks this judges fewer flat steps at the same bar (100STYLE heel strikes 8.3 % against 10.8 %, LAFAN1 31.9 % against 41.6 %). Seven labelled cases were sealed before scoring, Chisa's arrival steps and four flattened steps including version 6's trailing toe-off; all seven read as labelled.
- **The lockstep.** The upper arm's twist, not the forearm's roll, carried it: with the twist at 0 the gate's line read 0.60, and with the roll at 0 it stayed at 0.85. Each turn now draws its own size and timing (`WALK_STRIDE_FIT.armTurn`, `forearmTurn`, fitted in `walk-strides-v2.json`).
- **The travel.** In the capture walks the stride's pace explains 0.494 of the travel's change; the travel's own change is 0.092 of 0.151. The gait now draws that.

The `walk` scenario, seeds 1 to 6, 60 s, headless, at f949710f4 (before PR 295), at `main` and after:

| Reading | Before 295 | `main` | After | Capture |
| --- | --- | --- | --- | --- |
| `roll-every-step` failing, of 12 (v15 reading) | 3 | 3 | 3 | |
| Chain upper arm to forearm, failing of 12 runs | 0 | 8 | 0 | edge 0.811 |
| Chain upper arm to forearm, range | 0.47 to 0.70 | 0.68 to 0.89 | 0.10 to 0.69 | |
| `bilateral.hand.peakCorr` failing, of 12 | 9 | 1 | 0 | edge 0.564 |
| Pelvis travel size change, range | 0.107 to 0.219 | 0.154 to 0.266 | 0.125 to 0.200 | 0.107 to 0.231 |
| `strides-differ` failing, of 12 | 1 | 6 | 0 | |
| Palm's turn, deg | 1.74 to 2.72 | 7.55 to 10.03 | 6.00 to 10.37 | 3.65 to 17.11 |

`walk-form` v15 now fails only on `skate` (Chisa seeds 2, 3 and 5, Ellen seeds 1, 2, 3 and 5, unchanged from `main`, [issue 276](https://github.com/lschneiderny/airi/issues/276)), on `arm-shape` on Chisa seed 2, on `arm-swing` on Ellen seed 3, both as on `main`, and on Ellen's `roll-every-step` on seeds 1 to 3. `idle`, `idle-scripted`, `speak` and `talk` are bit-identical on both rigs.

What got worse or is new to watch:

- The gate's `smooth.armL.spikeRate` fails on 2 of 12 runs. On `main` the arms moved too little for it to be scored ([issue 299](https://github.com/lschneiderny/airi/issues/299)).
- `coverage.fingers` fails again on Chisa seeds 3 and 4 and Ellen seed 4, as before PR 295. The fingers are [issue 284](https://github.com/lschneiderny/airi/issues/284).
- The palm still turns more than capture's median: the swing alone turns it 4.5 to 4.8 degrees on the rigs, and the twist is added on top ([issue 298](https://github.com/lschneiderny/airi/issues/298)). Its size stays inside capture's band and is left as it is.
- With no draw of its own, the travel's change net of the pace already reads 0.068 to 0.132; with the draw, it reads 0.148 pooled, inside capture's 0.061 to 0.198 and above its median.
- Ellen's arrival step lands near flat on seeds 1 to 3 ([issue 296](https://github.com/lschneiderny/airi/issues/296)), and one of her heel strikes lands toe-down in a turn on seed 2 ([issue 297](https://github.com/lschneiderny/airi/issues/297)). Both happened before PR 295 too.
