# Walk form report

`report walk-form` judges one `walk` run of `qa:motion3d` line by line against capture of people walking. The report prints every bar with its value and source, so read a bar there. This page says what each line reads.

What a PASS does and does not prove is in [Idle acts report](idle-acts.md#what-idle-acts-and-the-goal-4-reports-prove-unit-m2).

## How it reads a walk

- **Walking** is horizontal root speed above 0.2 L/s. **Steps** are peaks of a foot's fore-aft displacement along the path, the last direction the root travelled above 0.2 L/s. Along her facing instead, a trailing foot peaks a step early while she turns. A planted foot's peaks are no steps.
- **Reach** tells a short step from a full one and is read along her facing. A step under 0.25 of the foot's median reach for that event is printed as a short step and not judged: a closing step is set down near flat beside the other foot.
- **Each step** is read at its most rolled frame within 8 frames (133 ms) of the finder's frame, because the finder samples a step 67 to 133 ms before heel contact.
- **Turns** are runs of frames whose travel heading changes faster than 0.5 rad/s. The travel heading is the root yaw low-passed at 0.5 Hz, because the root yaw carries the pelvis twist of every stride. It reads a turn 7 to 9 % smaller than the raw yaw.
- **A steady stretch** is a span of walking frames that do not turn, without each foot's first and last stride in it. Lines read there are the mean of both sides.

## Cases the run must hold

A missing case reads NOT-EXERCISED, so the verdict fails: one walking span of at least 20 s (W1), 10 strides on each foot (W2), 8 turns (W3), and more than 135 degrees in one turn or in two same-direction turns at most 1.5 s apart (W4).

## Judged lines

The capture band is P5 to P95 of the capture walks unless the line says otherwise. A line read over steady stretches is NOT-EXERCISED without one, or without the joints it needs.

| Line | Reads | Fails, for example |
| --- | --- | --- |
| `roll-every-step` | Every heel strike pitched at least 5.48 deg and every toe-off at most -7.79 deg. Needs 10 strides on the busier foot | A foot held flat through a full step |
| `skate` | Largest `skateContact` (or `skate`) and `feetMaxError` under 0.05 while she walks, starts or stops | |
| `wrist-lags` | How far the forearm's swing trails the upper arm's, at the largest signed r within 15 frames, with median r at least 0.5 on each side. Needs 3 windows | |
| `arm-opposition` | Per side, r of the upper arm's swing with its own side's foot, at most -0.5. Needs 10 strides on the busier foot. The gate takes \|r\| and passes the opposite | An arm that swings with its own leg |
| `turns-under-way` | At least 0.8 of the turns have a root ground speed of 0.05 L/s or more at their yaw midpoint | Turns made on the spot |
| `head-at-step-rate` | The head's pitch, its rise as a share of the pelvis's, and its fore-aft travel against the base of the trunk. See [head](walk-head.md) | |
| `travel-at-step-rate` | Fore-aft travel of the trunk's top and the head about the body's average progress. See [travel](walk-travel.md) | A trunk and head that ride the hips |
| `arm-swing` | Swing of upper arm, elbow, clavicle and wrist, inside the capture walks' middle half (P25 to P75). See [arms](walk-arms.md) | |
| `arm-shape` | The elbow bend's share above its mean, and the share of the chest's pitch the upper arm takes out. See [arms](walk-arms.md) | An elbow held straight through the back of the swing |
| `knee-at-strike` | Knee bend at the heel strike, as a capture walk is read. See [legs](walk-legs.md) | |
| `swing-foot` | When the swinging foot comes level again, and the toe's clearance. See [legs](walk-legs.md) | |
| `strides-differ` | How much arm, elbow, clavicle, chest and pelvis differ in size and timing between strides. Needs 10 steady pairs. See [strides](walk-strides.md) | Every stride the same |
| `pace` | The walk ratio: step length over cadence. See [strides](walk-strides.md) | |
| `palm-facing` | How far the palms face backward of the thigh. See [hands](walk-hands.md) | A palm held to the thigh |
| `palm-turns` | How far the walking palm turns with each stride. See [hands](walk-hands.md) | |

## Printed, not judged

- `stride-pace`: how much stride time and length change, and how much carries into the next stride. One walk of 2 minutes is too short to judge a carry; `lab:motion3d walk-strides <run>...` pools runs.
- Each turn's head lead. A 33 ms bar sits inside the noise of a product with no designed lead, so the visual review judges it.
- The pelvis-chest counter-rotation correlation, expected at most -0.3, and the timing of the palm's turns.
- Every heel strike and toe-off that fails the roll rule, with its time, foot and pitch.

## Limits

- At the most rolled frame, the roll bars are looser than at the displacement peak they were measured at.
- A missing roll on a closing or planted step is not seen.
- A turn slower than 0.5 rad/s of travel heading is not a turn.
