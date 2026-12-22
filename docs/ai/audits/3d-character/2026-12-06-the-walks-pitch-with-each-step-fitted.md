# The walk's pitch with each step, fitted (2026-12-06)

The first fix of the walk's [worst first](../../context/glossary.md#worst-first) list, [issue 181](https://github.com/lschneiderny/airi/issues/181): the gait's three nods, each judged on stills, are replaced by a fit to the 14 everyday 100STYLE walks ([lab-tools README](../../../../packages/lab-tools/README.md#the-walks-pitch-with-each-step)). The three links of the trunk and the neck each pitch with the step by the styles' median size at the mean direction of their lags, and the head's own link takes what leaves the head pitching in the world as the styles' median, 0.49 degrees. `fixtures/motion3d/walk-pitch-v1.json` in lab-tools holds the fit with its spread, and a test holds the gait's constants equal to it.

`walk-form`'s `head-at-step-rate` line passes on Chisa and on Ellen, where it failed before:

| Rig | Head pitch, deg: before, after | Head rise: before, after | Head fore-aft, L: before, after |
| --- | --- | --- | --- |
| Chisa | 5.49, 0.52 | 0.928, 0.990 | 0.0270, 0.0073 |
| Ellen | 5.30, 0.53 | 0.884, 0.992 | 0.0253, 0.0075 |
| Capture, P5 to P95 | 0.38 to 0.95 | 0.872 to 1.092 | 0.0073 to 0.0198 |

The fore-aft travel is at the low edge of its band. The head now pitches against the trunk: the head counter-nod reads 0.65 and 0.64 where it read -0.52 and -0.51, and the capture walks read 0.46 to 1.20. The head's pitch no longer grows with the style's bounce, because the fit holds one size for every style.

The arms hang from the trunk, so they follow the change. The forearm now swings 16.7 ms behind the upper arm on both rigs, where the left swung 33.3 ms behind and the right 50.0, and `walk-form`'s `wrist-lags` line, whose bar is 33 ms, fails. The gait's elbow lag is a constant tuned by hand with the old nods. It stays until the forearm tops the walk's list and is then fitted to capture ([issue 198](https://github.com/lschneiderny/airi/issues/198)).
