# Locked garments guard the arms

Date: 2026-12-18
Status: accepted under the owner's full-send authorisation for [issue 389](https://github.com/lschneiderny/airi/issues/389). The owner has not watched the result.

Amends decision 9 of the [body model ADR](2026-11-25-body-model.md): the performer's arm guard clears the model's hard volumes and the author's head and neck bodies, and also the rest shapes of its locked garments, which the arms do not plan around.

## Context

Issue 371 let the motion library own her quiet standing on MMD. The library's rests shift her weight to either side, and the generated arms keep hanging as the generated stand planned them. In the clearance sweep the forearm crossed the development rig's clothing in 46.6 % of `speak` frames, from 25.3 %, and a dress at idle with deep crossings in 15.7 % of frames, from 0.9 %.

A per-frame trace of the coat in `speak`, seed 1, found the cause. The arm channels were the same with and without the library. What changed was the hip under the arm: the forearm crossed whenever the hips jutted toward that arm, by the generated stand's roll of about 5 degrees or the library's of 3, and stayed clear when they jutted away. The library chooses its support side by itself, so it jutted the hip under the arm the generated stand had planned to hang free. The baseline's own 25 % is the same fault on the generated stand's other leg.

What the forearm crossed was the simulated cloth that lies on a locked garment: on the coat rig, the long hair that hangs over the coat at the hip; on the dress, the dress's own simulated panels. The coat and the dress are garments whose joints the author locked (mobility 0, under rule 7's 0.05 of the shoulder span), so they move with the lower spine as rigid clothing does and carry what lies on them. The rest solve cleared their bind shapes, but the guard that corrects the arm each tick cleared only the hard volumes, so it never saw a locked garment come toward a hanging arm.

Two other fixes were tried. Shaping the generated arms' contrapposto from the support the library shows left coat speech at 49.3 % of frames. Handing the library the arms left most rigs pierced in most idle frames, as issue 371 measured. A first version of this decision handed the locked garments to the performer as ordinary colliders. The arms then planned around them too: the coat rig lost its hand rub, wring, thumb twiddle, clasp and hands-behind acts, and the dress lost all of its back swing, because a garment's rest shape is coarser than its cloth and the hands meet in front of it or swing back past it.

## Decision

1. **A locked garment is rigid clothing to the arm guard.** The body model marks a garment `locked` when its mobility is at most 0.05 of the shoulder span, and `lockedClothing(model)` lists the rest shapes of those garments. The MMD adapter hands them to the performer as `BodyRigTraits.clothing`, and the arm gate measures them with the volumes.
2. **The arms do not plan around clothing.** The reach, its keys, the capabilities and the back swing come from the colliders alone. The corrector clears a second fit (`guardBody`): the same colliders and the clothing, each fitted alone to the rest hang, with the reach's back swing and capabilities.
3. **The rest does not move.** The rest solve still treats locked garments by rule 7 alone. The guard fits each clothing shape to the rest hang as it fits the volumes, so the resting arm rests where it rested, and the guard moves the arm only when the trunk carries the garment toward it.
4. **Free-swinging garments and hair stay out of the guard.** The simulator moves them, and decisions 7, 8 and 10 of the body model ADR decide how the arm and the cloth meet. Issues 303 and 338 own that work.

## Consequences

- The clearance sweep on the four contrasting rigs at seed 1, against the generated baseline at `5430b982a` and the library at `7263f8c49` (share of frames pierced): coat idle 51.7 and 23.6 to 3.0 %, speak 25.3 and 46.6 to 13.5 %, walk 25.5 and 17.7 to 4.6 %; dress idle 46.0 and 22.9 to 0 %, speak 13.9 and 18.1 to 0.7 %, walk 9.8 and 8.2 to 0 %; swimsuit and long coat unchanged or better. At seed 2, against the same two: coat idle 5.7 and 46.8 to 0 %, speak 31.2 and 41.2 to 5.0 %, walk 12.2 and 14.9 to 0.1 %; dress 2.4, 7.1 and 4.8 % at the baseline and 36.5, 12.9 and 5.2 % at `7263f8c49` to 0 % in all three. The dress's deep crossings at idle fall from 15.7 % (seed 1) and 6.4 % (seed 2) to 0. The mean upper-arm angle rises by 1.7 degrees at most, and no run has a tick without a clear arm pose. Every rig keeps the capabilities and back swing it had at `7263f8c49`.
- Coat speech keeps 13.5 %. In those frames the library does not hold her: the generated speech stand rolls the hips 7 to 9 degrees under the hanging left arm, and the forearm crosses the hair beside the coat, outside its rest shape. The generated-only run crosses in the same frames. While the library holds her, crossings fall from 347 frames to 5.
- The guard corrects a hanging arm more often on rigs with a locked garment, by a few degrees while the hip is under it. A gesture whose path crosses a garment's rest shape is pushed clear of it each tick, so its path can change on those rigs even though it was planned without the garment.
- The corrector fits the colliders twice on a rig with clothing, once at load. Each locked garment adds its rest shapes, 3 to 7 colliders on the measured rigs, to every corrector tick.
- A garment whose stiff top holds most of its vertices counts as locked even if its hem swings (`mobility` is the median). The guard then holds the arm off the hem's rest shape when the trunk carries it in. No measured rig has such a garment.
