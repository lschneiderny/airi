# Physics reference

```bash
pnpm lab:motion3d physics-reference [--fixture <id>]... [--resolutions 8,16,32] [--out <report.json>]
```

Runs the public `SecondarySolver` and an independent numerical reference on a few synthetic fixtures, and writes a JSON report (default `.temp/physics-reference/report.json`).
It helps a reviewer tell a missed impact from a difference between two models.
It is a diagnostic for these fixtures only.
It is not a gate, an acceptance limit, physical truth for hair or cloth, or a replacement backend.
It exits 0 when the report is written, whatever it finds, and 2 on a usage error.

- **Fixtures.** `pendulum-small-angle`: one bone released 0.05 rad off vertical, checked against the closed-form damped pendulum.
  `hair-abrupt-turn`: a four-bone chain hanging 2 units behind the turn axis, turned 90 degrees in three 60 Hz frames.
  `garment-fast-crossing`: a 0.6-unit sphere crossing a 0.4-unit sample at 600 units/s, 2.5 units per substep against a 1.73-unit chord.
  `garment-slow-crossing` repeats it at 60 units/s, `garment-near-miss` passes 0.05 units outside contact, and `garment-excluded` leaves the collider off the sample's eligible list.
- **Matched inputs.** Both sides share rest positions, masses, damping, gravity (98 units/s²) and units. The skeleton's base pose and each collider are polylines with knots on 60 Hz update times, which is what the solver interpolates between updates, so both sides receive the same prescribed motion. The solver's rig has no joint limit, spring, allowance or sheet.
- **Reference.** Point masses with bones held at length by Lagrange multipliers solved exactly, RK4, and projection of positions and velocities after every step. It runs at each `--resolutions` value, in steps per 1/240 s solver substep. Contact is a hard kinematic sphere tested for every eligible pair along every step's path, with no broad phase. Its code shares nothing with the solver.
- **Between-step sweep.** The solver is also run with one update per substep, so every substep state is recorded. A pair is a `between-step-miss` when two consecutive states are both clear but the straight path between them passes inside the summed radii. `geometricCrossing` reports what the geometry did; `solverResponse` reports whether the sample moved.
- **Numerical and modeling differences.** `numerical` holds the reference's refinement, with the larger of its last two changes as `uncertainty` (for a contact fixture, of the whole sample path as `trajectoryUncertainty`), swept hits the reference never answered, plus the difference between 60 Hz and per-substep updates and the worst bone-length error.
  A flag is raised when refinement changes a conclusion or the solver-to-reference difference is within ten times the uncertainty.
  `modelingDifferences` lists where the two models differ and which fixtures each difference affects.
  Because the pendulum has a single bone with a fixed head, it isolates the solver's time discretization.
  On the hair chain, scheme and modeling differences are combined.
- **Report.** Per fixture: inputs, setup, contact intervals, the sweep events with entry and exit times, trajectory deltas, peak swing, the largest per-update jump, settle times, a 60 Hz `series` for both sides, and a `replay` command.
  `digest` is a SHA-256 hash of everything except `run`, which records the revision, a dirty-tree flag, the Node version and the command.
  The same build gives the same digest on every run.

Limitations: the chain is free, with no limit, spring, sheet, link, self contact or carried sample.
Skeleton motion is straight between update times.
The solver's substep is fixed, so only the reference is refined.
A hard sphere's response to a 600 units/s collider is an idealised kick.
Results on imported rigs need the seven-rig matrix, textured review and app cost that the secondary motion quality milestone calls for.
