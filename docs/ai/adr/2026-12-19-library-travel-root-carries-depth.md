# The stage root carries her depth on MMD, and a stage goal leads her back toward the ground line

Date: 2026-12-19
Status: accepted. Issue [430](https://github.com/lschneiderny/airi/issues/430) under spec [365](https://github.com/lschneiderny/airi/issues/365). The owner chose that the root carries her depth. Current reference: the [3D character roadmap](../context/3d-character-roadmap.md), the stage-ui-mmd and motion-driver-humanoid READMEs.

## Context

Library travel turns her on a pivot ball, so each turn moves her off the stage's ground line in depth, about 0.3 leg for a quarter turn. VRM placed its scene root at that depth. MMD kept its stage root on the line (z = 0) and moved her hips by the depth instead. Natural knew nothing of that depth: when the library handed her legs back, her hips slid back over the root on the line while her feet stood where the walk had left them, so she leaned. The library kept the old depth, so the next walk swung her hips out again over feet that stood nearer the line. On the Mac trace of issue 430 this was the release error of 4.5 at weight 0.0015. On Linux, a launch after a short approach skated 0.46 with a foot error of 1.37.

With the depth handled, two more faults showed at the launch after Natural turns to the viewer. Natural's turn leaves her standing with her legs at full reach, on the balls of her feet. The library's solver planted each foot at the track's own heading, so a foot turned 45° by Natural swung round its heel. The meter measures the heel, so it did not see the swing. And a turn to the viewer between walks moves her the same way in depth every time. Over the Mac trace repeated four times, she ended 38.5 units (four legs) nearer the viewer, and the depth was still growing.

## Decision

1. **The stage root carries her whole root on MMD, depth included.** `MMDBodyRoot.setPose` takes `z`, the scene sets the model group's depth, and the library writes the hips relative to that root, as VRM already does. The feet, the Natural foot planner and the hand-back all use the same root `{ x, z, yaw }`. The host's placement, a drag and a home reset put her back on the line (z = 0). z = 0 stays the reference for calibration, home and goal projection. The generated gait walks at the depth she stands; switching to it does not snap her to the line.
2. **A stage goal leads her back toward the ground line beyond a band.** Within a quarter leg of the line, a goal lies at the depth she stands, as before (`stageGoalDepth`). Beyond the band, the goal's depth leads her back toward the band by at most tan 10° of the distance still to walk, so a walk bends no more than 10°. Her arrival may then face up to about 10° off the facing asked, inside `FACE_TOLERANCE`. No extra step is added after an arrival. Go home is a stage goal like any other: it leads her back toward the band as far as the walk's 10° allows, not onto the line, so a short return can still end outside the band, and when she already stands at home's x it does not walk her back to the line.
3. **A foot the library takes where it stands keeps its heading.** `plant` seeds each foot's heading from its heel-to-ball line. A foot held flat keeps that heading, and one that rolls onto its ball keeps the same turn off the track until it lifts. A foot Natural left on its ball is laid flat about that ball for the seed. Through the takeover blend the library holds that ball, and the contact meter measures the ball while it holds it.

## Consequences

- The release and the next launch on MMD no longer move a planted foot. On the headless ten-walk Mac sequence on the 9.7-unit rig, moving contact skate and foot error stay at or under 0.0013 and 0.013 units, against up to 0.29 and 1.31 on the base.
- Over the Mac sequence repeated four times, her release depth stays between -0.3 and 4.2 units and repeats with the sequence, where it grew to 38.5 units before.
- A walk that starts more than a quarter leg off the line bends back toward it, by at most 10°. The goal still counts as one on the line, so a change of depth alone never redirects a stride.
- Depth toward the viewer is drawn larger and lower, as it was on the base. Within the band she can still stand about 4 units nearer, which on the stage calibration draws her about 5% larger with her toes a few DIP past the work area's bottom edge. Her placement rectangle ignores her depth on both renderers. A tighter bound in front of the line broke the landing on a goal that moves while she turns, so the band stays symmetric.
- VRM gets the same goal depth through `createStageTravel`. VRM never calls `plant`, so the seeded heading does not change it.
- Natural's turn on the spot can still leave her standing on her toes with her legs at full reach, with a resting foot error of up to 0.44 units after many walks. The launch that follows can then exceed the gates' 0.05. That is Natural's stance, not travel, and is left to its own issue.
- Node tests: `library.test.ts` (a planted foot keeps its heading), `stage-travel.test.ts` (`stageGoalDepth`) and the stage-ui-mmd `library-travel.test.ts` (her depth through the hand-back and into the next walk).
