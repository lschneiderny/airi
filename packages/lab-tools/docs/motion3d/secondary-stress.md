# Secondary stress

```sh
pnpm lab:motion3d secondary-stress [--list] [--case <case or rig>]... [--seed 1] [--rates 30,60,144] [--fault drop-collider-pairs] [--out <report.json>]
```

Drives the public `SecondarySolver` through generated movements on seven small synthetic rigs and writes a JSON report (default `.temp/secondary-stress/report.json`).
Use it to isolate a failure on a rig small enough to reason about before repeating it on an imported model.
It is a diagnostic, not a gate or an acceptance limit.
It exits 0 when the report is written, whatever it finds, and 2 on a usage error.

- **Rigs.** `ponytail`, a free chain with sphere contacts.
  `twin-braids`, two chains in separate joint groups behind capsule shoulders.
  `wide-skirt`, a closed linked ring outside capsule thighs.
  `long-coat`, an open sheet with free edges, thighs and forearms.
  `layered-garment`, two rings in separate groups.
  `loose-sleeve`, a ring that encloses its own forearm.
  `hanging-ornament`, a lightly damped cord with a pendant five times heavier.
  The report states each rig's intent.
  Every chain is drawn hanging straight down and clear of what it may touch, so gravity holds the drawn shape.
- **Cases.** Each rig has a still `control` and `turn`, `stop`, `jump`, `crouch` and `reversal` at levels 1 to 3, for example `wide-skirt/crouch/2`. `--case` takes a case or a whole rig, and `--list` prints them all. The seed, kind and level fix every amplitude, duration and start time, and each rig receives the same movement. The report records the drawn values with their units and ranges.
- **Rates.** Each rate's updates write the movement's exact pose for their own time, then step the solver by `1 / hz`. The solver interpolates in a straight line between updates.
  `inputChordError` reports how far that line strays from the movement at substep times.
  Every reading uses the solver's state at its last substep, up to 4.2 ms before an update at 144 Hz, and the inputs the solver interpolated for that time.
  Each rate is compared with 60 Hz at every update time the two share, where their inputs are identical: every 1/30 s for 30 Hz and every 1/12 s for 144 Hz.
  Rates below 30 Hz would drop simulated time and are refused.
- **Readings.** Penetration episodes of each watched pair, sample to collider or sample to sample of another group, with the first and the deepest episode, its pair, and the movement event and body state where it starts and where it peaks.
  The report also gives each chain's largest swing and tip speed relative to the skeleton, settling after the movement, each sheet's narrowest and widest hem, the worst bone stretch, and the first non-finite state.
  An episode is a run of consecutive states in which one pair overlaps past 1% of the sample radius.
  That level marks moments to inspect.
- **Reference.** For `ponytail` and `hanging-ornament`, the [physics reference](physics-reference.md) runs the same movement with a knot at every substep. Each rate's chain tips are compared with it, together with the reference's own uncertainty. The report lists why the other rigs fall outside it: links, capsules or contact between samples.
- **Fault.** `--fault drop-collider-pairs` removes every sample-to-collider pair from the solver's rig, while the readings still watch them. On a crouch, the thighs then pass through the garment and an episode shows when and where.
- **Report.** `digest` is a SHA-256 hash of everything except `run`, which holds the revision, a dirty-tree flag, the Node version, the command and wall-clock timings. Each case has a `replay` command, and a case run alone reads the same as it does within the full run.

Limitations: the rigs are synthetic and use no joint limit, spring, allowance, bend limit or carried sample. The body is rigid apart from a crouch. Movements are continuous, so cuts, seeks, teleports, pauses and stalls are out of scope. Contact is read at states, not between them. The tool says nothing about imported MMD rigs, the deformed mesh, frame cost or the textured character.
