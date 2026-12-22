# Rest report

What a PASS does and does not prove is in [Idle acts report](idle-acts.md#what-idle-acts-and-the-goal-4-reports-prove-unit-m2).

C004 of goal 4 (version 6; version 5, goal 4 unit M2), on the spans of the run's `mode` events (idle, away, the user's return, listening), its `rest:` and `stance:` markers, and Natural's `idle:sleep:` reports of the sleep the runner's character mind decided.
The rest onset is the director's `IDLE_TO_SIT_MS` after the trace starts; the baseline is every frame before it, warm-up included (120 s of standing idle).
`drive`: the provenance names `qa-neutral-day-away` with the QA drive's values, compared by value.
`rest-share` (the director's report): rest on at least 90 % of [onset, away).
`sleep-onset` (owner decision "Rest measure: From sleep onset"): the scheduler's first sleep start at or after the away cue comes no later than 30 s after it (the designed delay's upper bound, plus 1/30 s for the 120 Hz grid and the per-frame report); no onset fails.
The return is the first mode cue after the away cue: the doze ends there, because the mind wakes her at the return or a mode that claims her releases the sleep.
Version 6 reads it so for `sleepy-no-clip` version 3, which returns the user in idle mode 10 s before the listening cue; version 5 ended the doze at the listening cue and read that wake as a break.
In version 2 runs the return is the listening cue, and every line of version 5 reads as it did.
`doze-share`: the body's rest state is doze on at least 90 % of [sleep onset, return).
`doze-unbroken`: before the return the scheduler does not end that sleep, and the body, once dozing, does not leave doze; when the scheduler did not break the sleep and the body never dozed, the body clause is vacuous and the line reads NOT-EXERCISED. `sleep-ends-at-return` (version 6): the scheduler's sleep ends at the return, at most 1/30 s after it, so a wake on the return that does nothing fails; in a version 2 run the listening cue releases the sleep there.
Without a sleep onset the doze lines and `reasons` read NOT-EXERCISED. In the bones: `rest-posture`, the mean nose-down head pitch and torso-lower (`spine`) pitch over the rest frames each at least 1.5 deg above the baseline (half of architecture 4f's +3);
`doze-pelvis`, the mean hips height over the doze frames from the sleep onset at least 0.006 L below the baseline (half of 4f's 0.012 L);
`returned`, the means of head pitch, torso-lower pitch and hips height over [cue + 6 s, cue + 10 s] within the baseline's [P1, P99].
`doze-head` has no clean rule yet (single-run peak bars are met by today's idle gaze, and the review's nod-off shape rule misses a 4f doze whose first sink lies under the entry ramp) and reads NOT-EXERCISED with its measured P90, so no run passes until it has one.
`doze-no-gaze-shift` (the lead's decision that the doze owns the head: no gaze shift while dozing): over the doze frames, no `gaze-shift:` marker of 10 deg or more (the gaze-shift bar) and a head-from-chest yaw range under 10 deg over the doze frames from 1.5 s after the sleep onset (the 4f entry ramp), so a slow scan or two small steps fail as well as a quick gaze shift.
`wake-smooth` (NOT-EXERCISED unless the rest state at the listening cue is rest or doze and `returned` passes): no upper-body pop and `smooth.armL`/`armR` spike rate at most the idle band's hi from the return to 10 s after the listening cue, counting the move into the first frame after the return; a SKIPPED rate is printed as not measured.
`reasons`: the stance reason `rest-fallback` during [onset, away) and `doze-fallback` during [sleep onset, return).
Refused when the cues are missing or out of order, the onset is not before the away cue, the trace has no `stance:` marker, or it ends before the wake span.
