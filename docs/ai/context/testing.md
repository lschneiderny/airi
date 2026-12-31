# Testing and QA

Use this guide to choose checks for a change. Package READMEs and QA skills
describe command mechanics; this page says what each check proves and when it
runs.

## Checks and what they prove

| Check | Runs when | Proves | Does not prove |
| --- | --- | --- | --- |
| Package tests (`pnpm -F <package> exec vitest run <path>`) | Inner loop, while you develop behavior in a package | The behavior under test, in that package. Add `--project node` or `--project browser` only when the package's Vitest config defines that project; most define neither, and Vitest then exits with an error. Use the browser project only when the behavior depends on browser APIs, rendered layout, or user interaction. | Anything outside those tests. |
| `pnpm verify` | Commit loop, after each change and before each commit | The branch meets the [project policy](../../../scripts/dev-tools/README.md#project-policy), lint passes on the changed files, the changed packages and their dependents typecheck, and the tests related to the changed code or test data pass, in each changed package and its dependents. Each step covers what changed since it last passed on the current branch. | Tests that are not related by imports, such as tests that read a file through `fs`, unless the file is a fixture under a package's `fixtures/` folder that a package source names; env-gated tests, which it names in a notice. |
| `pnpm verify --gate` | An upstream sync only. Pull requests and releases do not run it | The same three steps over every change from the merge base with `origin/main`, regardless of earlier passes. It runs related tests only, not the full suite. When the steps pass, it runs the QA the changed paths need: the clean-start smoke for app runtime code, `pnpm qa:test:model` for motion, and `pnpm qa:motion3d affected` for MMD body motion. | The full suite, how motion looks. |
| `pnpm test:run` and `pnpm test:root` | A whole-repository sweep, a change to shared fixtures or test data, and `pnpm release` | Every package's whole `test:run` suite through Turbo, including tests that read files through `fs`, and the root projects that belong to no package. Turbo reuses each suite that already passed on the same inputs. | Env-gated tests. |
| `pnpm release` | Before each desktop release, on Linux and on macOS | The full typecheck, every test (`pnpm test:run` and `pnpm test:root`), lint, both bundle checks, and the clean-start smoke, before anything is uploaded. | The installed package; install and start each installer by hand before publishing the draft. |
| Headless rig checks | A change to a renderer's motion | MMD: `pnpm qa:motion3d` drives body motion in Node, deterministically per seed, and `pnpm qa:test:model` runs the tests that need a local model. Live2D: `pnpm qa:test:model` runs the headless ForBOOTH rig (T2) test when `AIRI_QA_RIG_FORBOOTH` is set; `pnpm qa:live2d-rig` runs one trial by hand, and `pnpm qa:live2d-rig --idle <seconds> --rig <folder>` measures how far and how jerkily an idle moves a rig's picture. `pnpm qa:live2d-rig --controls --rig <folder>...` checks that each rig's head measure ignores the mouth, eyes, and blink. Live2D has no statistical gate. | How the motion looks in the app. |
| Arm clearance sweep (`pnpm qa:motion3d clearance`) | By hand, at the base and at the tip, for a change to the body model, the arm rest pose, the arm guard, or the collisions between arms and garments. The tip passes when `--compare` against the base shows no rig newly pierced in `idle-drive` (5 % or more of frames), none with new ticks without a clear arm pose, none resting more than 8 degrees further out, and none with more than 2 points more reversing cloth. The rigs the [body model ADR](../adr/2026-11-25-body-model.md) names as limited stay pierced and are read by eye | Per rig and scenario, in headless MMD runs with physics: how often, how deeply and for how long an arm's centreline passes through her body or clothing below the neck, the upper-arm angle, and cloth jitter; with `--compare`, the change against an earlier sweep. | Sleeve-surface overlap, legs, clip-driven arms, or how the arms look. |
| Live2D mind run (`pnpm qa:live2d-mind`) | By hand, at the base and at the tip, for a change to Live2D idle acts, their weights, or their pacing | `act`: what the character mind starts on a headless rig, with each start's origin, timing, and rig output beside the base idle on the same rig and seed. `pace`: per mode over seeds 1 to 100, mean starts and distinct acts per session, waits, and short repeats; `--compare` against the base's report. | How the acts look and feel; a busy user's pacing. |
| Desktop take (`pnpm qa:take`) | By hand, at the tip, for a change to Live2D idle acts, cursor or chat attention, or their pacing, where the live app matters | Over minutes of watching and then idle in the Electron stage, with a scripted user and a held desktop activity sample: the time each mode was actually credited, every act start with its order and end, the cursor reports, page errors, and an uncut recording to review with the timeline. | How the acts look and feel, which only [motion review](#motion-review) judges; pacing over many seeds, which `qa:live2d-mind pace` measures. |
| Storage write scan (`scripts/dev-tools/storage-writes.test.ts`) | `pnpm verify`, when a renderer source changes | Every storage write site in the renderer source writes a key that a state registry registration owns, from a file among its writers. | Keys built at run time, which `state-registry.browser.test.ts` checks; writes in Web Workers and libraries. |
| Project boundary lint (`scripts/dev-tools/lint/project-boundaries.test.ts`) | `pnpm verify`, when `eslint.config.ts`, a rule in `scripts/dev-tools/lint/`, the root `README.md`, or its support table parser changes | The repository's ESLint config rejects each listed violation of a package or ownership boundary, accepts its valid counterpart, and keeps the restrictions that a narrower config block would replace. | A violation that goes through a helper, another file, or a name built at run time. |
| Turbo input check (`scripts/dev-tools/turbo-inputs.test.ts`) | `pnpm verify`, when a package test, a code file of qa-tools, a code file under `scripts/dev-tools/` other than a test, a `package.json`, a `turbo.json`, `pnpm-workspace.yaml`, or the root `README.md` changes or is deleted | Turbo hashes each file outside its package that a package test of the fork imports or reads through `fs`, in the test's own task or in a task it depends on. For qa-tools, Turbo hashes exactly the root developer tools that its tests load, also through other modules. | Tests under a path that the support table keeps from upstream. Other reads in helpers and other modules, and paths that the test file alone does not decide. |
| Recorded motion scan (`scripts/dev-tools/recorded-motion.test.ts`) | `pnpm verify`, when a package's code, a body-motion package, the motion library, a package manifest, or a motion file changes | The shipped app depends on neither lab-tools nor qa-tools and imports neither by path, holds no `.vmd`, `.vpd`, `.bvh`, or `.vrma` file, every motion library file is listed in the library manifest with an unchanged content identity and original or verified redistributable provenance, and no body-motion source (`motion-driver-*`, `motion-library`, `stage-ui-mmd`, `stage-ui-three`) outside the approved library files holds a long numeric table. | A take fetched at run time or encoded as neither numbers nor a motion file; long tables outside the body-motion packages; Live2D motions that upstream ships; whether a provenance claim is true. |
| Rendered smoke (`pnpm qa:smoke`) | `pnpm release` runs it before each release; run it by hand when app runtime code changed and you need it sooner | The app starts from a fresh profile with no renderer or main-process error in any window. | Chat, speech, or motion behavior. |
| Rendered sessions (`pnpm qa:app`, the `airi-qa` MCP server) | A visible change to motion, expression, or speech | A real chat turn in the running app, with events and screenshots that show the change works. Use a Live2D or MMD model that matches the change. | Whether the motion looks natural; that is [motion review](#motion-review)'s job. |
| Web host bench (`pnpm -F @proj-airi/stage-web-host bench run`) | A change to `apps/stage-web-host`, with `--headless` on this machine and with `--client` on each device that must show the change | The page loads the model and draws it on that page: frame rate, core time per update, the errors the page caught, and the drawn frame | Speed on a phone, unless the run is on the phone. Speed in Safari, unless the page is secure. Sound, and anything a person must hear or say. |

On Linux, start `qa:smoke`, `qa:app`, `qa:bench`, `qa:bench-matched`, and every other command
that opens app windows through `pnpm qa:display run --`. On macOS, use
`pnpm qa:mac run` for isolated packaged-app and desktop QA inside a disposable
offline Tart VM (`smoke`, `install-launch`, `diagnostics-cli`, or `--script`).
Frame-timing benches still run natively on the macOS desktop through
`pnpm qa:display run -- pnpm qa:bench` because virtualization distorts frame
budgets. Plug the Mac in and turn Low Power Mode off, or every bench run is
invalid.

App runtime code means files under `apps/stage-tamagotchi/src/**`,
`packages/stage-ui*/src/**`, `packages/stage-shared/src/**`,
`packages/stage-pages/src/**`, `packages/stage-layouts/src/**`, or
`packages/character-mind/src/**`. When these paths change, `pnpm verify`
lists the smoke after its summary, and `pnpm release` runs it.

Rendered sessions are needed only for visible changes. Other app runtime
changes need the clean-start smoke at the branch gate, not a `qa:app` session.

## Motion review

A motion change is judged on two questions. Intent asks whether the change
did what it meant to do; motion checks, motion scores, the change clip a pull
request carries, and an agent looking at rendered frames answer it. Naturalness
asks whether the motion looks and feels right; only a person answers it, in
motion review, later. Motion review never gates landing, and an agent never
judges naturalness, so an agent's look at a grey mesh records intent and does
not count as reviewed. The [glossary](glossary.md#motion-review) defines these
terms.

Motion checks gate: the smoke, the model tests, the headless rigs, and
identity diffs. `/vault-sync` proposes a motion review note for landed commits
that changed motion, with the commit range, date, changed paths, and the
scenarios and seeds to replay, so a later complaint can be placed in time and
bisected by rendering again.
For MMD body motion the owner judges on the motion review site
([`apps/motion-review`](../../../apps/motion-review/README.md)) without running
the app: a scene of a whole motion, marked worst first, and a fix review that
asks whether one fix removed its fault. Agents read the owner's marks and
answers before tuning or designing motion; the
[motion QA skill](../../../.agents/skills/motion-qa/SKILL.md) says when.
Motion scores from the research tooling in
[`@proj-airi/lab-tools`](../../../packages/lab-tools/README.md) (`lab:*`)
inform tuning and never gate, although `lab:motion3d gate` keeps its name.
See the [motion QA levels ADR](../adr/2026-10-20-motion-qa-levels.md) for the
history of the motion levels.

## Platforms

macOS and Linux on KDE Plasma Wayland are the only platforms whose checks run.
Windows, sway, and X11 code stays in the repository and is not removed, but
it is planned, not checked: no check above runs there, and a change does not
need evidence from them.

The web host is checked on one iPhone in Safari, through the bench. Its headless
run uses Chromium on Linux, which does not show a Safari fault.

## Checks by change type

`pnpm verify` lists the rows below that it can detect from changed paths, under
`also needed, not run by verify`. The rows that need judgment, such as a
visible change, test data read through `fs`, or a performance-sensitive change,
are listed only here.

| Change | Required checks |
| --- | --- |
| Pure logic or package behavior | Package tests, then `pnpm verify`. |
| Browser-specific behavior or UI interaction | The package's browser project, then `pnpm verify`. |
| A test that reads a file outside its package | Add the file to that package's `test:run` inputs in `turbo.json`, so Turbo's cache sees it, then `pnpm test:run`. |
| A new storage key | A registration in `stateRegistry`, then `state-registry.browser.test.ts` in the stage-ui browser project and the storage write scan; see [State registry](state-persistence.md#state-registry). |
| Any change before landing | `pnpm verify`. Do not run `pnpm verify --gate` for a pull request. |
| App runtime code in the paths above | `pnpm verify`. `pnpm release` runs the smoke. A pull request that touches a render-loop path carries a cost check report, as the performance-sensitive row says. |
| Natural or Live2D motion | `pnpm qa:test:model`; set `AIRI_QA_RIG_FORBOOTH` in `.env.qa` so it runs the rig test. Naturalness goes to [motion review](#motion-review). |
| MMD body motion (`motion-driver-humanoid` performance or locomotion, `stage-ui-mmd` body) | `pnpm qa:test:model` and `pnpm qa:motion3d affected`; keep `AIRI_QA_MMD_MODEL` set in `.env.qa` so it runs the MMD model tests. Unless it prints NOT AFFECTED, run each affected scenario with `pnpm qa:motion3d run`; for every scenario the change must not move, run it at the base and the tip and require `pnpm qa:motion3d diff` to print `IDENTICAL`. To measure quality, score the runs with `lab:motion3d gate` or a topic report; these are motion scores, which inform tuning and do not gate. `pnpm verify` also runs the headless work budget (`src/composables/mmd/work-budget.test.ts` in stage-ui-mmd), which counts frame-pipeline work, not time. To raise a limit, re-measure, then give the entry and the commit body a reason, as the [stage-ui-mmd README](../../../packages/stage-ui-mmd/README.md#headless-work-budget) says. Naturalness goes to [motion review](#motion-review). |
| Wiring moved in the MMD scene (the order or inputs of the calls around the frame pipeline in `stage-ui-mmd`'s `MMD.vue`) | The app trace comparison, besides the MMD body motion checks. In a worktree at the base and one at the tip, each holding `mmd-app-trace.browser.test.ts`, `vitest.qa-model.ts` and its config lines, load `.env.qa`, set `AIRI_QA_APP_TRACE=1` and `AIRI_QA_APP_TRACE_FRAMES=1`, and run each script of the test in a fresh process: `pnpm -F @proj-airi/stage-ui exec vitest run --project browser src/components/scenes/mmd-app-trace.browser.test.ts -t <script id>`. Remove `.temp/app-trace` before each run. A run counts only when the test passed and wrote its `run.json` and every trace of the script, three for `s4-driver-switch`; move that folder aside. `pnpm qa:motion3d diff <base folder> <tip folder>` must print IDENTICAL for every trace, and each script's `frames.json` must hold the same three hashes, of the frames after frames 600, 1200 and 1800, at both commits. On the QA model the trace holds no physics-driven bone, so only these hashes see physics, and only at those three instants. A frame-hash mismatch that a rerun does not repeat can come from a texture that had not loaded at the first sample; rerun before judging. A script takes about 4 minutes. |
| A `lab:motion3d` report rule (`packages/lab-tools/src/t2-3d/reports`) | Labelled cases in a `lab:motion3d inject` labels file, sealed before any scoring, including injected faults that must fail the changed line; the report's version bump in its own commit; every other line of the report unchanged on the identity runs, read from `--json` verdicts or a `lab:motion3d matrix` receipt. |
| The web host (`apps/stage-web-host`) | `pnpm verify`, then a headless bench run. A change to loading, drawing, or speed also needs a bench run on the phone, with its summary in the pull request. See the [web host README](../../../apps/stage-web-host/README.md#the-bench). |
| Documentation only | `pnpm verify`, which lints the files and skips typecheck for Markdown. Markdown that a guard test reads still runs that test. For example, editing or deleting the root `README.md` runs `verify.test.ts`, and editing a doc in `docs/ai/context/` runs `policy-docs.test.ts`. |
| Performance-sensitive runtime change (frame loop, stage rendering, host CPU sampling, perf recording) | `pnpm verify`. Before the first edit, run `pnpm perf:cost profile` for the starting profile. After the final rebase, run `pnpm perf:cost check` and paste its report into the PR body; when it says `off`, reduce the cost or add an `Accepted cost: <reason>` line. `pnpm evidence status` checks both. The [cost check section](../../../packages/qa-tools/README.md#cost-check) describes the runs and the verdict. Start a cost check or a bench only when no other CPU-sensitive check is running. The nightly perf tracker and `pnpm perf status` still report findings on benchmarked commits, as the [perf reports section](../../../packages/qa-tools/README.md#perf-reports) says. |

Pull requests do not run the branch gate. The commit loop is incremental, and
`pnpm release` checks the whole repository before each release.

## Verify scope and results

See the [dev-tools README's verify section](../../../scripts/dev-tools/README.md#pnpm-verify)
for scope selection, last-pass records, and command behavior, and its
[`pnpm test:run` section](../../../scripts/dev-tools/README.md#pnpm-testrun)
for what Turbo caches. If a step fails, fix the cause and rerun it.
The test step reports every failing package in one run, and a rerun skips the
packages that passed and that the fix cannot reach.

When its output is not a terminal, verify prints its own lines and the tail
of a failed command, and writes everything else to a run log. A full run
takes minutes, so an agent that wants to keep working starts it with
`pnpm verify --detach` and later blocks once with `pnpm verify --wait`,
instead of polling a process or a log.

Every workspace package runs its own tests through its `test:run` script and
its own Vitest config, as upstream does. `pnpm verify` runs the related tests
of each affected package from that package; `pnpm test:run` runs every whole
suite through Turbo, one package at a time. A suite result is cached by
Turbo, so it must depend only on files and variables that `turbo.json`
declares for the `test:run` task. Gate a test that needs a local model, a
live service, or a private path on an environment variable; a package test
under Turbo never receives it, and `pnpm qa:test:model` or a direct Vitest
run does.

`pnpm verify --stats` reads the append-only step history without running
checks. It reports counts by step and scope mode, failure rate, median and
90th-percentile duration, and the five slowest executed steps with worktree
and branch. Skipped results count toward totals but not duration or
failure-rate calculations. Use `--since 2d` to filter by a positive duration,
or `--json` for machine-readable output. Malformed records are skipped and
counted. History is separate from last-pass data; setting
`AIRI_VERIFY_HISTORY_DIR` redirects only history.

## Machine load

Checks run at the width their tools choose; nothing schedules them across
worktrees. A load test on 2026-11-19 (three lanes of typecheck and tests on a
16-core, 31 GB workstation) finished in 208 s without coordination and in
322 s under the CPU slot broker that the
[testing redesign ADR](../adr/2026-11-19-testing-redesign.md) removed, with
CPU pressure under 10%, at least 7 GB free, and no desktop stall. Keep no more
than three heavy lanes active at once.

Frame-timing work needs a calm host instead: `qa:bench` and `qa:bench-matched`
launches and `qa:stage measure` wait for one, judged by `decideHostContended` in
`@proj-airi/stage-shared/perf/usage`, and a bench run or a stage measurement
sampled on a contended host is invalid. `qa:stage capture` takes one reading by
the same rule and refuses a busy host; `--wait-quiet <s>` makes it wait, and
`--allow-busy` captures anyway. Start such work only when no other heavy check is
running.

## Flaky tests

A flaky test is a bug. Record the failure and fix its cause. Do not turn
intermittent success into a pass by adding arbitrary sleeps or weakening
assertions.

## Tool references

Use the [dev-tools README](../../../scripts/dev-tools/README.md) for verify,
history, `test:run`, `qa:test:model`, `qa:display`, and `qa:mac` command mechanics, and
the [QA tools README](../../../packages/qa-tools/README.md) for
smoke, app sessions, rig runners, evidence, and CLI mechanics. For perf
recording, `pnpm perf`, and `qa:bench`, use the
[perf reports section](../../../packages/qa-tools/README.md#perf-reports) and
the [usage performance recording ADR](../adr/2026-11-14-usage-performance-recording.md).
The bench of the web host is in the
[web host README](../../../apps/stage-web-host/README.md#the-bench).
Motion, screenshot, and browser procedures live in the
[motion QA skill](../../../.agents/skills/motion-qa/SKILL.md),
[Vishot skill](../../../.agents/skills/use-vishot/SKILL.md), and
[browser skills](../../../.agents/skills/use-agent-browser-for-airi/SKILL.md).
