# Secondary solver: hair and cloth without Bullet

Date: 2026-12-11
Status: accepted. The user approved the [secondary solver spec](https://github.com/lschneiderny/airi/issues/209) on 2026-12-11. The solver landed with [issue 212](https://github.com/lschneiderny/airi/issues/212); the app still runs Bullet until the cutover gate of the spec passes. Current mechanics: the `./secondary-solver` section of the [humanoid motion driver README](../../../packages/motion-driver-humanoid/README.md#secondary-solver). Terms: [secondary motion](../context/glossary.md#secondary-motion), [secondary solver](../context/glossary.md#secondary-solver), [author's physics rig](../context/glossary.md#authors-physics-rig).

## Context

An MMD model's author builds a physics rig of rigid bodies and spring joints for hair, cloth and ornaments. The app runs that rig in Bullet through Ammo. Skirts and gowns pass through the legs, cloth shakes while she stands still, and a long skirt moves like a chain of boxes. Bullet steps hundreds of boxes and capsules a model; one step costs about 10 ms on the main thread, so the frame pipeline allows two steps a frame and drops the rest of the time, and the motion depends on the frame rate.

On a made-up 12 second walk-like motion in Node, Bullet left a simulated body's centre more than 0.05 units deeper inside a body collider than at rest in 193 of 720 frames on Vivian, and on Chisa a bone still turned 34 degrees a frame after 4 seconds of standing still.

Research found no maintained library that builds a lattice from PMX joints, honours PMX modes, groups and limits, and writes bone rotations back. A throwaway prototype on the branch `lschneiderny/chore/cloth-solver-prototype` (commit `da932d760`, never merged) showed a particle solver on the author's own bone lattice at a fraction of Bullet's cost, with no piercing and no rest jitter on the same motion. The user approved its look.

## Decision

1. Hair, cloth and ornaments move on the secondary solver, a renderer-neutral particle solver in `@proj-airi/motion-driver-humanoid/secondary-solver`. It reads the author's physics rig through a reader in the MMD stage package and needs no setup per model. Each simulated bone is a segment between two particles; the author's joints become limits, springs and links; particles are pushed out of the author's bone-following bodies.
2. Bullet is removed by one cutover pull request once the solver passes the gate of the spec on the seven gate rigs: piercing, layer crossing, rest jitter, arm clearance, bone stretch under 5%, an unchanged performer, and a lower `physics.update` cost. Until then the solver is reachable only from a `qa:motion3d` option and a motion review query option. The cutover pull request appends the last commit that runs Bullet to this record, so a later reader can rerun Bullet in a worktree.
3. The loop is "small steps" (Macklin and others, 2019) with compliant constraints from XPBD (Macklin, Müller and Chentanez, 2016): a fixed substep of 1/240 s and one pass over every constraint a substep. Substeps happen at fixed simulated times with a carry, every frame input is interpolated by time, and at most 8 substeps run an update. A frame longer than 33 ms therefore slows hair and cloth, and the solver trails the frame by less than one substep.
4. A substep solves bone length, the joint spring, the joint limit, links, long range attachments, collisions, contact between simulated bodies, then bone length again.
5. The solver is deterministic: 64-bit positions, no clock, no random number, and no dependence on object order outside its tables.

### The soft-limit constant

Joint limits are soft: one substep takes back 16% of a violation (`SECONDARY_LIMIT_RELAXATION`). This is one constant for every model.

The rigs are built on Bullet's soft limits: under Bullet, joints the author locked still bend, and limited joints pass their limits. A hard limit makes those rigs stiffer than their authors drew them. The constant was chosen in the prototype. On 2026-12-11 the prototype's comparison script measured it against Bullet and against hard limits, on the prototype's walk-like motion with the hang at 8 degrees, over the moving part of the motion:

| Rig | Solver | Limited joints pass their limit by, mean | Locked joints bend, mean |
| --- | --- | --- | --- |
| Vivian | Bullet | 0.59 degrees | 2.67 degrees |
| Vivian | 16% a substep | 0.55 degrees | 1.02 degrees |
| Vivian | hard limits | 0.13 degrees | 1.08 degrees |
| Chisa | Bullet | 1.92 degrees | 4.70 degrees |
| Chisa | 16% a substep | 0.33 degrees | 3.25 degrees |
| Chisa | hard limits | 0.25 degrees | 2.36 degrees |

On both rigs the limited joints pass their limits by more at 16% than with hard limits and by less than under Bullet. On Vivian they pass them about as far as under Bullet, and the locked joints bend about as little as with hard limits. On Chisa the locked joints come most of the way to Bullet's bend; Chisa's limited joints pass their limits far less than under Bullet, where the same rig also turns a bone by 34 degrees a frame at rest, so its Bullet figures include that shaking. A softer constant was not tried. The cutover gate measures piercing and rest jitter with this constant on all seven gate rigs.

### The rest-sag rule

Without a spring toward rest, garments sag to their joint limits and lose the silhouette their author drew. Every segment therefore gets a spring toward its rest direction, stiff enough to carry the mass that hangs below it at a set bend: compliance `restLength × angle / (mass below × 98)`. Where the author's own spring is stiffer, the author's spring wins. The 98 is MMD's standard gravity and does not follow the gravity setting, so lower gravity lifts hair and cloth toward their drawn shape and zero gravity holds them in it. The angle is the hang setting, per model, default 8 degrees; at 0 the rule is off. `applyHang` computes the springs, and a new angle applies in place without a reset.

### Bone stretch

Bone stretch reached 35% inside the prototype on Chisa's braids. Two measures hold it:

- The last length pass moves each bone's end onto its rest length from its head, root to tip, so no stretch is left for a later bone to share. Moving only the end adds velocity the constraint did not earn, so the head's velocity gives back 0.9 of the end's correction, as in "Fast Simulation of Inextensible Hair and Fur" (Müller, Kim and Chentanez, 2012). On a six-bone chain pulled sideways at 40 units a second, this halved the stretch that the rest of the substep leaves (8% against 20% for a mass-weighted pass), and the tip moved no faster.
- Long range attachments (Kim, Chentanez and Müller, 2012) hold each moving particle within its shortest path through bones and links from the nearest particle the skeleton places. In a one second stall, they cut the stretch the rest of the substep leaves on a six-bone chain from 184% to 36%.

### Contact between simulated bodies

Added with [issue 228](https://github.com/lschneiderny/airi/issues/228). Without contact, layers settled into each other: in the `walk` gate run, layer crossing was 837 of 1,800 frames on Vivian and 1,800 of 1,800 on Chisa, against Bullet's 14 and 31. On Chisa the inner and outer skirts, drawn about 0.4 units apart with radii summing to about 0.2, collapsed onto each other; on Vivian the sleeves swung into the skirt and the back hair sank into it. Bullet keeps them apart by contact, so the cause was missing contact and not a reading rule.

- Contact acts between two collision samples of different joint groups: the connected sets of simulated bodies under the author's joints, as the layer crossing measure reads them. A pair is in contact only when the samples' bodies may touch by groups and masks; a link sample needs both of its bodies allowed.
- Each sample is a sphere of its radius. A pair keeps at least `min(rest distance, sum of the two radii)`, the rest distance being the pair's distance in the rest pose, so what the author drew overlapping stays that close and comes no closer. The factor on the radii sum stays 1.
- The correction is shared by inverse mass, with no friction. Contact is solved after the collisions against colliders and before the last length pass.
- Candidate pairs are found once per update on a hashed grid of the samples where the last update left them, within 0.25 units beyond the radii sum. Cells are sized for the median sample, and each pair is found by its sample of the larger radius. A margin of 0.5 found three times as many pairs on Chisa and raised the solver's cost by a quarter without changing the crossing count.

The bones' samples sit on the line between their particles. The author's bodies need not: on Vivian's hair some sit up to 0.35 units off the bone, so the measures, which read body centres, can see crossing or piercing where the samples are apart.

### What the solver does not model

- Twist of simulated bones. A swing carries a bone from one direction to another; the solver adds no twist.
- Translation of simulated bones. PMX modes 1 and 2 are read alike: a simulated bone swings about its head, and its head stays where its parent puts it. A mode 1 body that Bullet lets drift off its parent stays attached.
- Rotation limits per axis. A hang joint's limit is one cone, the widest of its three axes.
- Rotation springs per axis, and rotation inertia. A particle has mass only; a joint's rotation spring becomes one spring at the bone's end from the largest of its three values.
- Contact inside one joint group, and friction between simulated bodies.
- A body's offset from its bone's line. Collision and contact samples sit on the line between a bone's particles.
- Garment mesh vertices, wrinkles finer than the author's lattice, and PMX soft bodies.
- Friction, restitution and angular damping. Linear damping is applied as Bullet applies it.
- Collision between a fast collider and a particle it passes within one substep. Candidates are searched along the collider's path, but each substep tests where the collider is at that substep's time.

## Alternatives

- Keep Bullet and tune the rigs. Rejected: every model would need tuning, Bullet's cost stays, and the frame-rate dependence stays.
- Another rigid-body engine (Jolt, PhysX, Havok, babylon-mmd's Bullet build). Rejected: the same rigid-body chain model pierces the same way.
- Jolt or Rapier soft bodies. Rejected: no joint limits or angle springs per bone, a second WASM runtime, and Rapier's soft bodies are weeks old.
- Upstream `@moeru/three-mmd` spring bones. Kept as a baseline only: it has no sideways links, so skirts pierce between chains. Its numbers sit beside Bullet's in the baseline file and gate nothing.

## Consequences

- One substep size and one limit constant for every model; behaviour changes if either changes, so neither is a setting.
- The user gets one new control, the hang setting, beside gravity. Physics on and off and gravity keep working.
- Ammo's 1.9 MB bundle leaves the app at the cutover.

## Follow-up: the cutover gate's first comparison

Added on 2026-12-12 by [issue 215](https://github.com/lschneiderny/airi/issues/215). The gate runs on the seven gate rigs showed five faults in the solver as decided above. Each change below was proven on the gate runs (seed 1, 30 s after 10 s of warm-up) and on Node tests of made-up rigs.

- **The hang spring is a joint torque.** The rest-sag spring pulled a bone's end toward the direction its parent's swing gives it and pushed back only on the bone's head. Its target turns with the parent and the parent felt none of it: a follower load, which flutters. Now the spring turns the bone toward that direction and its parent the other way by the same torque, as Bullet's joint spring does, at the same stiffness against the turn. The parent's share follows its swing exactly: the shortest turn from where its own parent points it, which twists about the parent as it bends. The spring runs before the bone's length step, which moves the parent's end away from where its swing was measured. A further child's spring leaves its parent alone, because its head is off the parent's end and is set from the parent after the solve.
- **The length pass gives back by mass.** The last pass moves each bone's end onto its rest length and gives the head no push back, so on a chain that tapers to light tips the missing momentum runs into the tips until they whip about. The head's velocity gives back 0.9 of its child's move, as before this ADR's first follow-up, but scaled by the child's mass over the head's when the child is lighter. Unscaled, a name tag of 0.1 to 0.2 units of mass on Chisa, hanging from a particle of mass 50, kept the chain turning by up to 15 degrees a frame at rest. The give-back carries a lattice that a capsule pushed through 0.021 back into it once the capsule stops; dropping the part of the give-back that points into a collider fixed that, but kept the skirt on Ellen's body jittering by 0.14 degrees a frame at rest, so the give-back stays whole.
- **Forks have no links.** The two hard links that held each further child's head to its parent fought the sideways links of a braid: on Aemeath, whose braids fork into strands that are linked across, every braid spun by up to 180 degrees a frame at rest. The head now goes where its parent's swing carries it (next item) and nothing else holds it.
- **Fork heads follow their parent.** The last pass puts a further child's head where its parent's swing carries it, before it sets lengths. The drawn bone cannot twist, so a head that turned about its parent's bone left the solver's hair outside a collider at a place the drawn hair was not. On Chisa, hair forked off one bone passed into the upper body's collider in 2 to 81 frames of `walk` and `settle`; with the head on its drawn place, head-hung piercing is 0.
- **Made-up ends push nothing.** Where the reader made a bone's end up, from the file's tail or the body's Y axis, because the body sits on the bone's head, the segment is `endOnly`: its spring and limit move only its end. Its head is the parent's end, and pushing it turns the parent and with it the direction the push aims at. On Vivian these are the weight bones of hair, scarf and ties: a locked end twice as long as its parent, some bent back 165 degrees over it, which spun by up to 180 degrees a frame. Applying the rule to every bone without a simulated child also settled Vivian, but it broke the frame-rate bound with two chains in contact (6.4 degrees against 3), so it is kept to made-up ends.

On a made-up chain of 30 bones whose masses fall from 15 to 0.0001, with a root that bobs 0.05 twice a second, the largest turn of a bone in a frame fell from 5.6 degrees before these changes to under 2. Aemeath's rest jitter in `settle` fell from 108 degrees a frame to 0.02, with no piercing and no layer crossing.

The line in "Contact between simulated bodies" that blamed bodies off the bone's line for Vivian's head-hung piercing is superseded: with these changes that piercing is 0 on Vivian, whose bodies still sit up to 0.5 units off their bones.

## Follow-up: rest depth on every collider, and bodies off the bone's line

Added on 2026-12-12 by [issue 215](https://github.com/lschneiderny/airi/issues/215). After the first follow-up, two faults kept seven gate lines failing on Chisa and Elysia.

- **Rest depth on every collider.** A sample the author drew inside a collider it may touch may stay as deep as it rests, whichever bone carries the collider; before, only a collider on the bone its chain hangs from had this allowance. The piercing measure reads the same rule on both backends: a pair counts only past its depth in the rest pose. Chisa's skirt waistband is drawn 0.195 inside the capsule of a sibling bone of its anchor, and no turn of the skirt clears it: the solver pushed it out every frame and the measure counted the whole depth. Chisa's `idle-drive` went from 452 pierced frames at 0.060 to none.
- **Bodies off the bone's line get a carried sample.** A simulated body whose centre lies off its bone's line by more than its radius gets one more sample at its centre. The bone carries it rigidly: it sits at its offset from the bone's head on the current skeleton, turned by the shortest turn from where the skeleton points the bone to where the bone points now, and a push on it moves the bone's head and end by their share at its place along the bone. Its radius is the body's own: a sphere's or capsule's radius, a box's smallest half extent. It meets colliders only, not other samples. Elysia's crystal is a box whose centre sits 0.5 off its bone; with only the samples on the line, the elbow reached its centre in 19 frames of `settle` at 0.079 deep. Now none, in `settle` and in `walk`.

The arm clearance line still fails where a forearm passes through a skirt, on Aha, Aemeath and Elysia: the solver's skirts hang closer to the legs than Bullet's. That is [issue 291](https://github.com/lschneiderny/airi/issues/291).

## Follow-up: skirt rows hold their width

Added on 2026-12-12 by [issue 291](https://github.com/lschneiderny/airi/issues/291). On Aha the solver's skirt hung close to the legs, so the hanging forearm passed through it: in `idle-drive` the skirt tips sat 3.50 units from the body's axis on the solver, 5.52 on Bullet and 8.10 as drawn. Measured per row on that run, the rows did not leave their plane or tilt; they shrank. Row 14's perimeter was 49.7 as drawn, 40.5 on Bullet and 27.9 on the solver.

- **A sideways link reads its joint's position limits by direction.** The reader took a sideways joint's widest position limit as slack in both directions. Aha's skirt joints limit B's frame against A's to `x` in `[-s, 0]` and `y`, `z` in `[-s, s]`, with `x` along the line between the two panels and pointing from B to A: on Bullet a panel may part from its neighbour but not close in, so a row may widen and not shrink. The reader now reads the limit box in the joint's frame and gives each link how far it may shorten (to the box's nearest point) and lengthen (to its farthest corner). Diagonals keep one range both ways. With this alone, row 14's perimeter rose to 42.9, but its mean radius only to 4.22 against Bullet's 5.64: the row kept its length by folding within its plane.
- **A row bends only as far as its joints let it turn.** Bullet's sideways joints also limit how far two neighbouring panels turn against each other. Where a particle has exactly two sideways neighbours whose joints limit turning to under 90 degrees, a bend keeps its signed height over the line between them, measured across the bone that ends at it, within the heights a corner opened or closed by the two limits together gives, opened no further than straight; a row drawn straight may bend to either side. Each joint turns its neighbour by its own limit, so the corner turns by their sum. Reading only the larger limit made the range too narrow: under a stand with the hips rolled, Bullet's settled skirt lay outside it at 61 of Aha's 195 bends, the solver's bends held a steady residual at rest, and the bends that engaged late in the hold shook Aha's hem at 0.378 degrees a frame. With the sum it settles at 0.002. A distance between the two neighbours was tried first; it lets a row settle folded over onto its other side, where the distance holds as well, and on Aha in `speak` the hand pushed a flap at the skirt's open seam across the front, where it stayed. The signed height cannot be met on the other side. Bends are soft, at the joint limits' 16% a substep; at full strength the same push threw the skirt up past the hips. Bends are for rows that repeat down a sheet: a row bent at one depth only gets none. Aemeath's braids tie their strands at one bone each; under their own weight they hang through the drawn corner, where Bullet keeps it, so those four bends fought the hang at rest and left her right braid swinging at 0.108 degrees a frame at the end of the settle hold, against 0.025 without them. A particle with more than two such neighbours is a hub and gets no bend: Elysia's back hair ties 15 strands to one bone, and bends between every pair of them threw the hair through the head.

Aha `idle-drive`, mean over the run, as drawn / Bullet / before / after: skirt tips from the body's axis 8.10 / 5.50 / 3.48 / 5.26; row 14's perimeter 49.7 / 40.5 / 27.9 / 38.8 and its radius about its own centre 7.91 / 5.64 / 3.71 / 5.51. Aha's rest jitter in `settle` fell from 22.3 degrees a frame to 0.007.

## Follow-up: a sheet's contacts keep the side they met

Added on 2026-12-12 by [issue 291](https://github.com/lschneiderny/airi/issues/291). On Vivian the solver's skirt passed into the forearm in all three clearance runs: 0.63, 0.30 and 0.15 of frames pierced, against 0.00 to 0.01 on Bullet. Traced per sample, no collider caused it. Her arm bodies' masks leave out the skirt's group on both backends, and the hand has no body past the wrist. The skirt met the sleeve, a ring of simulated samples around the forearm with no bends, and each contact pushed both samples apart along the line between their centres. Once a skirt sample was past a sleeve sample's centre, that push carried it further in, so it parted the ring and settled inside it, 0.05 to 0.09 from the forearm's axis. With every contact turned off the same runs read 0.016, 0.016 and 0.033.

- **A pair of a sheet's sample and a sample on no sheet keeps the side of the sheet it met on.** A sample is on a sheet when a bend's row passes through its end or head, or ends there. When such a pair is first found, it records which side of the sheet the other sample stands on, along the normal of the sheet at the bend. It keeps that side while the pair is found on each update and forgets it once the pair is no longer found. A sample that has come to the other side is pushed toward the mirror of where it stands across the sheet's plane: fully right across the sheet's sample, fading to the usual push one radius to the side. A sample that came through further than the pair keeps apart goes back as far as it came. The fade keeps the push continuous; a switch, and a fade at the contact distance instead of the radius, made Aemeath's ribbon shake against her curved skirt and Vivian's walk pierce half its frames. Pairs of two sheets keep the line between them: at Chisa's hem, layers of skirt interleave with mixed sides, and keeping a side there made the layers cross for 45 frames and shake at rest.
- **Collider pushes stay along the nearest surface.** Pushing a sheet's sample out of a collider along the sheet's normal was tried, as a switch and as the same mirror. Aha's arm does meet her skirt, and both forms made her worse: `speak` pierced 0.61 and 0.68 of frames, against 0.43 before.
- **Adding lattice samples between the chains did not settle it.** With them on top of one-sided contacts, Aha's `speak` passed at 0.065 but `idle-drive` rose to 0.218 and `walk` to 0.108. They are not used.

Clearance, pierced share of frames, as main's solver / after / Bullet: Vivian `idle-drive` 0.632 / 0.000 / 0.000, `speak` 0.296 / 0.002 / 0.004, `walk` 0.153 / 0.000 / 0.006; Aha `idle-drive` 0.145 / 0.143 / 0.056, `speak` 0.432 / 0.433 / 0.076, `walk` 0.038 / 0.038 / 0.022. Aha's skirt still parts around the arm as a ruffle, where one chain's sample is pushed out of the arm and the one above it pushed in; her `speak` is about one frame worse. The pair-side table costs about 0.25 ms a frame; every rig stays under Bullet's mean and p95.

Chisa's `speak` body-hung depth stays at 0.053 against a limit of 0.050, on main's solver and after. The pair is the waistband row スカート_0_12 against the chest capsule 上半身3. The row's joint locks it at 0 degrees, its head is fixed to the skeleton, and the head is drawn 0.856 from the capsule's axis, inside its 1.032 radius. The stand posture's chest lean in `speak` lowers the capsule onto the row, and a locked bone cannot swing clear. Bullet's soft joints let the body slide off it.

## Follow-up: damping relative to the skeleton

Added on 2026-12-12 by [issue 313](https://github.com/lschneiderny/airi/issues/313). Some bones whose hang joint locks rotation turned far past their lock on the solver: on Aemeath `Bone_Hair051_M` sat 52.5 degrees turned in the median frame of `walk` and reached 70.0, where Bullet reached 12.9; on Aha `月七1-1` reached 55.9. Traced per substep, no link, collision or contact moved them. The bone's end stayed where it was while the walk carried its head forward, and the limit dragged it back by its 16% each substep. These bodies have the author's linear damping of 1. Damped against the world, such a particle loses all its velocity each substep and moves only by the corrections of that substep, so the limit's share sets how far it trails: about 7.5 degrees of new excess a substep in `walk` against 16% taken back settles near 50 degrees. Bullet also takes all of such a body's velocity, but then solves its joints on velocities, so the body follows its parent rigidly. With the limit made hard, the same bone held within 4 degrees.

- **Damping acts on velocity relative to the skeleton.** Each substep a particle loses the author's share of its velocity relative to where the skeleton carries its rest position at that substep, in place of its velocity in the world. A particle with damping 1 therefore moves with the skeleton and its limits. A particle with damping of 0.99 keeps 98% of its relative velocity a substep, so the change is largest on the bodies authors damp fully. "Linear damping is applied as Bullet applies it" in "What the solver does not model" is superseded.

The new `limitExcess` reading of the secondary measures reports, per run, how far simulated bones turn against their parent past the widest limit of their hang joint. Largest over the four gate runs, in degrees, and the largest median of a run, as main's solver / after / Bullet:

| Rig | Largest | Median |
| --- | --- | --- |
| Vivian | 152.0 / 151.0 / 118.8 | 0 / 0 / 3.07 |
| Chisa | 71.7 / 71.2 / 135.7 | 5.47 / 4.51 / 11.58 |
| Ellen | 105.8 / 105.3 / 27.3 | 3.52 / 3.11 / 7.28 |
| Aemeath | 134.7 / 64.9 / 99.8 | 6.55 / 5.22 / 9.79 |
| Carlotta | 56.4 / 137.7 / 46.0 | 0 / 0 / 0 |
| Elysia | 59.0 / 56.3 / 68.7 | 2.52 / 2.80 / 8.67 |
| Aha | 82.0 / 93.8 / 95.9 | 0 / 0 / 3.62 |

Bullet's figures include twist, which the solver does not make. The fully damped locked chains of Aemeath and Aha now hold at 0 degrees, where Bullet's joint error lets them give up to 13. The largest turns that remain above Bullet's come from pushes the soft limit cannot hold for a frame or a few:

- Ellen `Q_0_12`, the skirt's top row, locked: in `speak` the right forearm capsule `右ひじ` passes through it for 7 frames, and the collision pushes the row out by up to 87 degrees each frame while the limit pulls it back. Bullet lets the forearm into the row instead: its `speak` run pierces 24 frames at 0.2 units, on `Q_1_12` and `右ひじ`.
- Ellen `右D_17_1`, the tip of a locked ornament chain of mass 0.01, rests on skirt rows of mass about 11. Contact shares its push by inverse mass, so the tip takes nearly all of it and turns up to 61 degrees in `walk`.
- Vivian's sleeves, limited to 10 degrees, hang on rings of hard links around the forearm and meet the skirt; in `idle-drive` `左袖_1_4` sits 66 degrees turned in the median frame and reaches 161. Bullet's sleeves turn up to 119 degrees too.
- Carlotta `左Sleeve_10` turns 147.7 degrees for one frame of `walk`: contact with the back hair pushes its light end further than the bone is long, and the last length pass sets the bone along the pushed end. The next frame it is back at 9 degrees. Before this change the same bone stayed within 10.4 degrees in that run and the pop fell elsewhere.

The change also moves the arm clearance sweep, because the 0.9 to 0.99 damped skirts now keep up with the hips. On Aha the skirt that flipped over the forearm settles: `speak` drops from 0.4325 to 0.0442 and `walk` from 0.0375 to 0.0283, and both now pass; `idle-drive` stays failing at 0.1458 against 0.1433 before. On Vivian `walk` rises from 0 to 0.0200 against a limit of 0.0158, the one line that goes from pass to fail. Traced, the left hand passes into skirt rows `裙_4` to `裙_6` at the hip in five episodes of at most 0.3 s. Her arm and wrist bodies `左腕`, `左ひじ` and `左手首` leave the skirt's group 6 out of their masks, so the hand may not touch the skirt on either backend, and Bullet's hand passes into the same rows (0.0058). Against the hips, walking moves those rows 0.15 to 0.20 units along the hips' z axis from where they sit at idle on Bullet, 0.25 to 0.32 after this change, and 0.07 to 0.13 the opposite way before it. The skirt now follows the body as Bullet's does, slightly further. The run lead accepted that line for this change, since three lines improve and the locked-chain lag it removes is visible.

The median of `limitExcess` joins the cutover gate: per gate run, the solver's median turn past the limit may exceed Bullet's by at most 1 degree. After this change every run of the seven rigs passes it, the solver's median below Bullet's on each. The largest stays a reading: one-frame pushes and Bullet's twist make it noisy.
