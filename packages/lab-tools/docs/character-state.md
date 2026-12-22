# Character state simulator

```bash
pnpm lab:character simulate --scenario <name|file.json> [--days <n>] [--seed <n>] [--json]
pnpm lab:character render --stage <stranger|friendly|close|intimate> [--mood <bucket words>]
```

`simulate` exits 1 on an invariant violation. `render` prints the exact `system:character` text for a relationship stage.

`lab:character` exercises the layered character state in `@proj-airi/stage-shared/character-state` without the app, a model, or a clock. It does not import `stage-ui` and makes no model calls.

`simulate` replays a scenario day by day with a UTC logical day that rolls over at 04:00 UTC. It applies every event through the real reducer (`applyEvent`), samples the state at the half hour of every simulated hour (`advance`, `readCharacter`, `renderCharacterContext`), and checks these invariants after every event and at every sample: raw mood within the 2.5 headroom per axis; model-cue-only raw within 0.65, the burst peak of the rolling cue budget (`budget / (1 - 2^(-window / halfLife))`, rounded up); while nothing but model cues has ever moved her mood, overall valence within `tanh(atanh(restingValence) + 0.65)`, rounded up (0.64 at the default resting value; the summary reports it as `modelOnlyValenceBound`, which is `null` once a touch, reply, or event has moved her mood); temperament within its clamp of the resting disposition; relationship levels in [0, 1]; each day's gain within its daily ceiling `G`; at most one stage-up per dimension per rollover and none between rollovers; equal results for one `advance` and for the same span split in two; pruning never changes `moodAt`; and rendered text without digits.
The daily table shows the valence range, temperament valence, the three levels, the stages, the hours the reading was `pointed`, and the applied and rejected events.
`--json` prints the same data with a summary and the first 50 violations; the run duration goes to stderr.

Built-in scenarios live in `src/character-state/scenarios/`:

| Scenario | Shows |
| --- | --- |
| `typical-month` | The plan's A7 month: a reciprocated greeting, one unanswered reach-out a day, an evening session with three model cues and two touches, a significant positive every third day, away days 15 to 17, and a hurtful event on day 22. |
| `model-spam` | One `brighter` cue per minute for the whole run; the rolling budget holds model-only raw valence at or below 0.65 and overall valence at or below 0.64. |
| `absence` | Ten ordinary days, twenty days away, and a return: familiarity erodes while closeness and trust stay. |
| `hurt` | A bad day of hurtful and tense events, then a lonely day of unanswered reach-outs; shows when the reading turns `pointed`. |

A scenario file is JSON with `name`, `description`, `days`, optional `startDate`, `profile`, `awayDays`, and `autoReturn`, and `routines` whose `events` take an `at` time (`HH:MM` UTC; times before 04:00 belong to the end of the logical day), a `kind`, and an optional `repeat` (`count`, `everyMinutes`).
The simulator derives the `exchange` of user turns (the third of a logical day is the first real exchange), the `consecutive` count of unanswered reach-outs, and a `return` event before a user turn that follows a gap longer than a day.
A `model-cue` takes a MOOD cue body (`brighter: reason`) or weighted bodies picked with the seeded random source, so a run is deterministic for a seed.
The `fault-contribution` kind injects a raw mood step around the reducer; use it only to prove that the invariant checks fail, as `src/character-state/fixtures/invariant-violation.json` does.
A relative `--scenario` path resolves against the directory the command was started from.
An unknown scenario, a malformed file, or an invalid argument exits 2.

`render` prints the text the app would send for a stage preset: `friendly` pairs with trust `open`, `close` with `open` and `knows-you`, and `intimate` with `confiding`, `knows-you`, and three milestones.
Without `--mood` the buckets rest at the default resting disposition, so `stranger` prints nothing (the app sends no character text at rest).
`model-eval/fixtures/character-stages/<stage>.json` holds `{ stage, text }` for each stage for a later live model run (M2); the tests keep them equal to `render`.

The starting values in the ADR's Known gaps depend on the trust and closeness pace. After you change a constant, run `pnpm lab:character simulate --scenario typical-month --days 90` and read the day-30, day-60, and day-90 rows before you change a stage threshold.
