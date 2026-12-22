# The walk's legs, fitted (2026-12-11)

[Issue 207](https://github.com/lschneiderny/airi/issues/207): with the pelvis's travel fitted, `walk-form`'s `knee-at-strike` line failed at 20.2 and 20.5 degrees against a bar of 20. `lab:motion3d walk-legs` reads each leg from the places of its four joints, the same way on a capture walk and on a headless run ([lab-tools README](../../../../packages/lab-tools/README.md#the-walks-legs)).

The bar was not read like for like. It took the knee at the gait's own recorded strike, which a capture walk does not record, and the lab reads a strike a few frames earlier, where the foot's reach peaks. Read there, the 14 everyday 100STYLE walks bend the knee 2.7 to 15.2 degrees (P5 to P95, median 6.6), and the generated walk read 16.8 and 16.9: outside, above 13 of the 14. `walk-form` version 10 reads the knee there against that range.

Two things in the legs were outside capture and are fitted (`WALK_LEG_FIT`, held equal to `fixtures/motion3d/walk-legs-v1.json` by a test):

- **The knee at the strike.** The bob planned the leading leg to reach 0.990 of its length, by hand. Capture's median is 0.998. A rig's leg IK misses its target past 0.993, so the gait plans the fit as far as the rig holds it, 0.992, one thousandth inside the limit.
- **The swinging foot.** It hung toe-down until 45 % of its swing, so it came level late and the base of its toes passed at or under its standing height. It is now most toe-down where the capture walks' median puts it, 0.702 of a stride after its own strike, and turns toe-up from there.

The mean of the two legs, on the `walk` scenario, seed 1, 60 s, headless, read with the turns left in:

| | Knee at the strike, deg | Leg's reach at the strike | Foot most toe-down at, of the stride | Foot level again at | Toe's clearance, L | Ankle's range, deg |
| --- | --- | --- | --- | --- | --- | --- |
| Chisa before | 16.8 | 0.9893 | 0.775 | 0.929 | -0.013 | 31.0 |
| Chisa after | 14.5 | 0.9920 | 0.700 | 0.884 | 0.033 | 19.5 |
| Ellen before | 16.9 | 0.9891 | 0.750 | 0.927 | -0.000 | 29.3 |
| Ellen after | 14.9 | 0.9916 | 0.700 | 0.881 | 0.040 | 17.4 |
| Capture, median | 6.6 | 0.9982 | 0.702 | 0.899 | 0.025 | 24.3 |
| Capture, P5 to P95 | 2.7 to 15.2 | 0.9910 to 0.9997 | 0.671 to 0.732 | 0.854 to 0.915 | 0.010 to 0.051 | 13.6 to 28.9 |

`walk-form` version 10 passes on both rigs, where version 9 failed on the knee. Its new `swing-foot` line judges when the foot comes level and the toe's clearance; the walk before the fit fails it on both rigs.

The feet's largest miss of their targets rose with the straighter leg, from 0.0077 to 0.0135 model units on Chisa and from 0.0021 to 0.0038 on Ellen, and Ellen's largest contact skate from 0.0164 to 0.0183, against bars of 0.05. A planted ankle moves 0.0000 leg lengths before and after.

The longest step a rig may take follows the planned reach, so Ellen, whose reach limits her step, steps 0.599 leg lengths where she stepped 0.589, at 1.42 steps a second where she took 1.45. Chisa's step is not limited and keeps its length and rate. The trunk's, the head's, the pelvis's and the arms' fits are untouched, and their lines read as before on both rigs.

Outside the capture walks and not fixed here:

- The knee at the strike is inside the capture walks' range at its top, because of the rig's reach limit ([issue 236](https://github.com/lschneiderny/airi/issues/236)).
- The knee bends again before the other foot strikes: 23.2 and 23.3 degrees against 7.5 to 18.5 ([issue 234](https://github.com/lschneiderny/airi/issues/234)).
- The foot is on the floor when its reach peaks, where a person's is still 0.016 to 0.042 leg lengths up ([issue 235](https://github.com/lschneiderny/airi/issues/235)).
- The step is narrower than capture's: 0.467 and 0.477 spacings of the leg joints against 0.477 to 0.900 ([issue 237](https://github.com/lschneiderny/airi/issues/237)).
- The strides are more alike than capture's, which is not read like for like yet ([issue 238](https://github.com/lschneiderny/airi/issues/238)).
