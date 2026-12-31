# Developer tools

Root commands for working on this repository with many worktrees and parallel agents. They belong to no package.

| Command | What it does |
| --- | --- |
| `pnpm verify` | Lints changed files, typechecks changed packages and their dependents, and runs the tests related to the change in each changed package and its dependents. Each step checks only what changed since that step last passed on the current branch. |
| `pnpm wt ls \| new \| rm \| gc` | Lists, creates, removes, and garbage-collects worktrees. |
| `pnpm dev:top` | Shows dev process memory and CPU per worktree, flags orphans, and stops one worktree's processes. |
| `pnpm qa:display up \| down \| status \| env \| run \| shot` | Runs a headless, GPU-accelerated KWin session on Linux, so agents can run the Electron app and live QA without touching the user's desktop. |
| `pnpm qa:mac doctor \| setup \| run \| status \| down` | Runs packaged macOS desktop QA inside a disposable, offline Apple Silicon Tart VM, cloning from a golden base image and deleting the clone on exit. |
| `pnpm qa:kwin-probe [--seconds N] [--cursor] [--bus <address>]` | Loads the AIRI KWin bridge into a QA session's KWin, prints its messages as JSON lines, then unloads it and confirms KWin no longer has the scripts. |
| `pnpm release <year>.<month>.<n> [--dry-run]` | Builds this machine's desktop installers for a fork release and uploads them to a draft GitHub release. See [`pnpm release`](#pnpm-release). |
| `pnpm publish-update --store <directory> [--dry-run]` | Builds `main` as an update bundle, signs it, and writes it to the release store that a private update feed serves. See [`pnpm publish-update`](#pnpm-publish-update). |
| `pnpm qa:test:model` | Runs the test files gated on `AIRI_QA_*` variables, such as the MMD runner, Live2D rig, and mocap reference tests, with `.env.qa` loaded. `pnpm verify` skips these files and names this command. |
| `pnpm check:bundle` | Builds the Electron app and fails if the main window loads three, three-mmd, three-vrm, Tres, or the motion library at startup, if the build holds a motion data file, or if any renderer chunk contains the dev-only motion QA bridge. |
| `pnpm test:run` | Runs the `test:run` script of every workspace package through Turbo, one package at a time, each with its node and browser projects. Turbo first builds the packages a test depends on, and it skips a package whose inputs match a cached pass. A failed package does not stop the others. Extra arguments go to Turbo, for example `pnpm test:run --force` to ignore the cache. See [`pnpm test:run`](#pnpm-testrun). |
| `pnpm private-data --staged \| --message <file> \| --diff <from> <to>` | Fails when added lines or a commit message name this machine's user, host, or Git email, a home folder other than `/home/user`, or a mounted volume. The Git hooks and `pnpm verify` run it. See [`pnpm private-data`](#pnpm-private-data). |
| `pnpm test:root` | Runs the root Vitest config, which holds only the tests that belong to no package: the `dev-tools` and `root-scripts` projects. |

## When to use

- Use `pnpm verify` before finishing a task, instead of root `pnpm lint` and `pnpm typecheck`.
- Use `pnpm wt` to create and remove worktrees, so installs use the shared store and removal survives Windows path limits.
- Use `pnpm dev:top` when the machine is slow, to see which worktree and tool is responsible.
- Use `pnpm qa:display run -- <command>` on Linux for any agent run that opens app windows, such as T3 runs, agent-browser sessions, and Vishot captures, while the user keeps working on the desktop.
- Use `pnpm qa:mac run` on Apple Silicon macOS for isolated packaged app and desktop QA without touching the user's desktop, TCC database, or personal data. Keep performance benchmarks native under `pnpm qa:display run -- pnpm qa:bench`.
- Use `pnpm check:bundle` after changing how the stage, settings, or hosts import a renderer package.

## When not to use

- Use root `pnpm typecheck`, `pnpm lint`, `pnpm test:run`, and `pnpm test:root` for a release or a whole-repository sweep. `pnpm verify` only covers what changed since the base.
- `pnpm verify` does not run QA gates or Electron builds.

## Environment-gated tests

Some tests run only when a variable is set, for example `it.runIf(process.env.AIRI_QA_MMD_MODEL)(...)` for tests that load a local MMD model. `pnpm verify` does not load `.env.qa`, so it skips them. When its test step skipped such files in a package the change affects (a changed package or one that depends on it), or a gated file that changed itself, it prints one `verify notice:` line after the summary. The notice names the files and the unset variables. It is not a failure.

`pnpm test:run` never runs them, even when the variable is set in your shell. Turbo starts each package's tests with only the variables that the `test:run` task in `turbo.json` lists, and no gate variable is listed, so a cached result never depends on a local model or a live service.

`pnpm qa:test:model` finds the gated files itself, so a new gated test needs no registration. It parses every test file that reads `process.env` (`gateVariables` in `lib/gated-tests.ts`) and counts these gates:

- the condition of `.runIf(...)`, and of `.skipIf(...)` unless it is a bare `process.env.X` (that test runs when X is unset);
- the condition of an `if` whose body declares a test or calls `expect`, such as `if (mocapDir) it(...)`;
- inside those conditions, constants declared in the file, such as `const skipReason = !rigRoot ? ... : undefined` or `const enabled = Boolean(process.env.X)`.

A variable read with a fallback (`process.env.X ?? defaultPath`) is optional and is not required. An `if` around output only, such as writing evidence when a directory is set, is no gate.

It keeps the files whose gates are all `AIRI_QA_*` variables, the only keys `.env.qa` can set, and loads `.env.qa` without overriding shell values. It runs the files whose variables are all set with Vitest in each file's own package, not through Turbo, so the variables reach the tests and no result is cached. It prints one line naming the files it skipped and their unset variables. It exits 2 without running anything when no gated file has its variables set, or when a set variable names an absolute path that does not exist. `pnpm wt new <name> --qa` writes `AIRI_QA_MMD_MODEL` to `.env.qa` for a new worktree. Tests gated on other variables, such as the macOS foreground-window tests, still need their variables set by hand.

## Node compile cache

Node keeps a compile cache only when something enables it: `NODE_COMPILE_CACHE=<dir>`, or a parent process that calls `module.enableCompileCache()` without a directory and so writes under `os.tmpdir()/node-compile-cache`. Some agent harnesses do the latter and pass the directory on to every child through `NODE_COMPILE_CACHE`. On a tmpfs with a fixed inode table, those files filled every inode on 2026-11-12.

The launcher (`scripts/dev.mjs`), `pnpm verify`, `pnpm test:run`, and the install of `pnpm wt new` set `NODE_COMPILE_CACHE=<checkout>/node_modules/.cache/node-compile-cache` for the processes they start, but only when the variable is unset. The `test:run` task in `turbo.json` passes the variable through to each package's tests. A value you set, including an empty one, is kept. The directory belongs to the checkout, so `pnpm wt rm` deletes it with the worktree. `compileCacheEnv` in `lib/compile-cache.ts` makes this decision. To move an inherited `/tmp` cache, set `NODE_COMPILE_CACHE` in your own shell or agent environment. `pnpm qa:doctor` reports the temporary directory's inode and space use and flags a cache directory inside it.

## Quiet dev output

Use `AIRI_DEV_QUIET=1 pnpm dev` (or another `dev:*` command routed through `scripts/dev.mjs`) to keep full child output in `.temp/dev/<package>-<script>-<timestamp>.log`. Set `AIRI_DEV_LOG=<path>` to choose a file; relative paths start at the repository root. The console shows the log path, one `[dev] ready <url>` line, error-looking lines, and the exit status. Ctrl+C and SIGTERM still stop the child tree. Without quiet mode, output is unchanged.

## `pnpm verify`

```bash
pnpm verify                      # changes since each step's last passing tree
pnpm verify --gate               # full branch against the merge base with origin/main (upstream syncs)
pnpm verify --only lint,test     # some steps
pnpm verify --base <ref>         # another base, such as the branch a stacked branch starts from
pnpm verify --dry-run            # print the plan and commands
pnpm verify --detach             # run in the background and print the run id
pnpm verify --wait [<run id>]    # block until a run ends and print its report
pnpm verify --stats              # summarize recorded step outcomes
pnpm verify --stats --since 2d --json
```

Verify compares with the merge base of `HEAD` and `origin/main`, or local `main` in a clone without `origin/main`. `--base <ref>` selects another ref. Verify does not fetch, so run `git fetch origin` first when `origin/main` may be old. When local `main` is behind `origin/main`, verify prints one line with the number of commits and the base it used.

The steps, in the order they run:

- **lint** first checks the [project policy](#project-policy) over the whole branch, then runs `moeru-lint` (oxlint, then ESLint with its cache) on the changed files, leaving out tracked links, then [`pnpm private-data`](#pnpm-private-data) on the lines added since the step's base, identity only on an upstream-sync branch. When code or an English source string changed, it also runs `x18n check`, which fails on a translation key missing from `en` that its baseline (`.x18n/check-baseline.json`) does not hold. The x18n plugin `x18n-translation-keys.ts` finds keys that a string constant or a helper of the same file completes. The ESLint rule `airi/no-dynamic-i18n-key` keeps keys in a form x18n can read, and accepts those that constants complete. The scan does not follow scopes, so a constant whose name the file also gives to a parameter, a `let`, or an import completes no key. It runs first because it is the cheapest step. When it fails, typecheck and test are reported `skipped (not run: lint failed)` and verify exits 1. When ESLint's summary says every problem is fixable with `--fix`, verify prints `hint: every lint problem above is auto-fixable: run pnpm lint:fix, then verify again`. Verify never fixes files itself.
- **typecheck** runs `turbo run typecheck --filter=...{./<package-dir>}` for each changed package. Markdown (`.md`, `.mdx`) and `.txt` files do not count as changes for this step, so a documentation-only change skips it. Directory filters cover its dependents and accept scopes derived from Git trees. Turbo caches results in the main worktree's `.turbo/cache`, which all worktrees share. A change to a root file that every package reads (`tsconfig*.json`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `turbo.json`, a root `.d.ts`) typechecks every package.
- **test** first rebuilds stale workspace packages with Turbo, because tests import built output such as the i18n locales.
- **test** then force-rebuilds each package under `packages/` whose newest `dist` file is still older than its newest `src` file (`staleBuildPackagePaths` in `verify-plan.ts`). Turbo hashes file contents: when a rebase or checkout rewrites a source with content Turbo built before, the build is a cache hit, the outputs on disk already match, and Turbo leaves `dist` with its old modification time. Checks that compare modification times, such as `assertCoreAgentDistCurrent` in lab-tools, would then refuse the build. The forced rebuild runs `turbo run build --force --only` for those packages alone, after the first rebuild has built their dependencies.
- **test** then runs `vitest related` on the changed code files and test data files, in one Vitest process per place, one after the other. The first process uses the root config, which holds the projects that belong to no package. Then each changed package and each package that depends on one, according to `turbo ls --filter=...{<package>}`, runs in its own directory with its own config. A package in neither group cannot import the changed code, so it is skipped. Test data is JSON or YAML, such as fixtures, gate bands, and locales, except `package.json`, `tsconfig*.json`, and the workspace and lock files. `vitest related` runs the tests that import a changed file, but not tests that read it through `fs`. For a changed JSON or YAML file under a package's `fixtures/` folder, verify also passes the package's sources that name the file, such as a fit module that holds `new URL('../fixtures/motion3d/stand-v2.json', ...)`, so the tests that import them run (`fixtureReaders` in `verify-plan.ts`). A name built at run time, such as `bands-v${version}.json`, is not seen.
- **test** derives each package command from that package's `test:run` script (`relatedTestCommand` in `verify-plan.ts`): `vitest run --project unit` becomes `vitest related --run --passWithNoTests --project unit <files>`, and a variable the script sets, such as `NODE_OPTIONS`, is kept. The script stays the one definition of how a package's tests start. A package without a `test:run` script is skipped.
- **test** adds `policy-docs.test.ts` when a doc in `docs/ai/context/` changes. The test reads the docs through `fs`: in each doc that says it describes the code, outside the glossary's Conflicting usages section, every cited repository path must exist and every cited camelCase, PascalCase, or SCREAMING_SNAKE name must occur in a tracked source file.
- **test** adds `verify.test.ts` when the root `README.md`, `verify.ts`, a `verify-*.ts` file other than a test, `project-policy.ts`, `utility-groups.ts`, `private-data.ts`, `private-data-plan.ts`, `lib/git.ts`, or `lib/vue-attributes.ts` changes or is deleted. The test starts these CLIs as processes and reads the README's support table from disk, so no import links them.
- **test** adds `storage-writes.test.ts` when a `.ts` or `.vue` file under `packages/*/src` or `apps/stage-tamagotchi/src/renderer` changes. The test reads those sources and the state registry through `fs` and fails on a storage write that no registration owns; see [State registry](../../docs/ai/context/state-persistence.md#state-registry).
- **test** adds `lint/project-boundaries.test.ts` when `eslint.config.ts`, a `.ts` file directly in `scripts/dev-tools/lint/` other than a test, the root `README.md`, or `project-policy.ts` changes or is deleted. ESLint loads the config and its rules, and the config takes the paths that two rules skip from the README's support table, so no import links them to the test. The test lints rejected and accepted snippets under production file names, and fails when a config block drops an earlier block's restriction.
- **test** adds `recorded-motion.test.ts` when any file under `packages/motion-driver-*`, `packages/motion-library`, `packages/stage-ui-mmd` or `packages/stage-ui-three`, a code file under `packages/` or `apps/`, a package's `package.json`, or a `.vmd`, `.vpd`, `.bvh`, or `.vrma` file changes. The test fails when the shipped app (`apps/stage-tamagotchi` and every workspace package it depends on, development dependencies included) reaches lab-tools or qa-tools, when a shipped source imports them by path, when a shipped package holds a `.vmd`, `.vpd`, `.bvh`, or `.vrma` file, or when a body-motion source holds a run of more than 64 numbers, counted across the brackets of nested arrays, or more than 4000 numbers in all. Files in `packages/motion-library/library` other than motion data files are exempt from the number counts only when the library manifest lists them with their current content identity and with original or verified redistributable provenance that permits transformation, repository distribution, packaging and redistribution and names no research dataset; any other file there fails. Tests, stories, and fixture files are not shipped and are not read. It cannot see a take fetched at run time, one encoded so that it reads as neither numbers nor a motion file, or a long table in a shipped package outside the body-motion packages, and it cannot tell whether a provenance claim is true. These guards are `fileGuards` in `verify-plan.ts`.
- **test** adds `turbo-inputs.test.ts` when a package test, a code file of qa-tools, a code file under `scripts/dev-tools/` other than a test, a `package.json`, a `turbo.json`, `pnpm-workspace.yaml`, or the root `README.md` changes or is deleted. The test fails when a package test of the fork reads a file outside its package that Turbo does not hash for it, or when `turbo.json` does not list exactly the root tools that the qa-tools tests load; see [`pnpm test:run`](#pnpm-testrun).
- **test** adds the desktop app's `check-launcher.test.ts` when `electron.vite.config.ts`, `ergo.config.ts`, `electron-builder.config.ts`, `src/launcher/index.ts`, `src/shared/update-source.ts`, or a launcher script in `scripts/` of that app changes or is deleted. The test builds the launcher from those configs in a process of its own, so no import links them.
- **test** adds the desktop app's `build-diagnostics-wrapper.test.ts` when one of these configs, the shell command `build/airi-diagnostics`, or a source of the diagnostic command or its wrapper changes or is deleted. The test builds both and runs them as processes.
- **test** adds the KWin `scripts.test.ts` when `bridge-script.js` or `cursor-script.js` changes or is deleted, and the Minecraft `js-planner-worker.test.ts`, `js-planner.test.ts` and `brain-teardown.test.ts` when `js-planner-worker.ts` changes or is deleted. `vitest related` does not follow a `?raw` import or a process that starts by its path.
- **test** adds the Minecraft `status-replay.test.ts` and the stage-ui `gaming-minecraft.test.ts` when a source of `packages/server-runtime` or `packages/server-sdk` changes or is deleted. The tests load the runtime by path, because neither package depends on it, and the SDK from its build, which `vitest related` does not link to the source.
- **test** passes the changed files to each Vitest process in one command on Linux and macOS. On Windows the list is split to stay under the CreateProcess command-line limit, and each process then runs once per part.

The test step runs related tests per package, not each package's whole `test:run` suite through Turbo. Measured on 2026-11-18, on a 16-core workstation:

- Most packages the fork works on are dependencies of `stage-ui`, and a whole-suite step would run every dependent of a changed package. A change under `stage-ui` would run the suites of `stage-ui` (176 s alone), `stage-pages` (61 s), `stage-tamagotchi` (109 s), and `qa-tools` (112 s): about 8 minutes one after the other, or about 4 minutes with three packages at once. The related-test step had a median of 134 s.
- The whole suites are still one command away. `pnpm test:run` runs them through Turbo's cache, and it also runs the tests that read a file through `fs`, which `vitest related` cannot see. Run it before landing a change to shared fixtures or test data.

Each package's tests run in their own Vitest process. Do not gather the browser projects of several packages into one process: `@vitejs/plugin-vue` 6.0.8 keeps one descriptor cache per Node process, keyed by absolute file name, while it derives a component's scoped id from its path relative to each Vite server's root. With two roots in one process, one server can serve a component's scoped style under the other root's id, and the component renders unstyled for that whole run.

A failed command stops the remaining commands of the lint and typecheck steps. The test step runs every command after one fails, then fails and names each failed command in the summary.

Each step prints its scope. Plain verify uses that step's last passing tree on the current branch, including committed, staged, unstaged, and untracked changes since that tree. A commit without verification does not advance the baseline. Comparing working-tree snapshots also avoids repeatedly checking unchanged untracked files.

The per-branch record lives at `<git common dir>/airi-verify/last/<encoded-branch>.json`, with slashes percent-encoded. It holds the merge base, a `{ tree, head, recordedAt }` entry per step (`steps`), and one per test label (`testLabels`). A missing or malformed record, missing step entry, changed merge base, or pruned tree falls back to the full branch scope and prints why. Detached HEAD always uses branch scope and never reads or writes a last-pass record.

After a pass, only that step's entry advances. Skipped and failed steps leave their entries unchanged. A pass against a different merge base starts a new record so old entries cannot narrow the other steps. Dry runs never write records. Files must remain unchanged during the step before the last-pass record is written.

A test label names the related tests of one place, such as `tests related to changes (packages/audio)` or `tests related to changes (root projects)`. When the file list is split, several commands share one label. The test step records a label's pass as soon as every command of the label exited 0 on an unchanged working tree, even when another label fails. It records none after a failed rebuild, because the tests may have imported stale output. The next run skips a label when the merge base is the recorded one and the plan for the files changed since the label's recorded tree does not hold that label. It skips no label whose recorded tree differs in a `package.json`, `tsconfig*.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, or `turbo.json`, because the plan selects no tests for those files. So a rerun on the same tree runs only the labels that have not passed, and a rerun after a fix also runs the fixed package, the packages that depend on it, and the root projects. The summary names the skipped labels after `already passed, not run again`. The two rebuild commands always run. `--gate` skips no label.

Use `pnpm verify --gate` to check a full branch regardless of previous passes, as an upstream sync does. It exits 2 on any branch but `<username>/chore/upstream-sync`. Pull requests use `pnpm verify`, and releases use `pnpm release`. After the summary, every run lists the checks the branch still needs that verify does not run, under `also needed, not run by verify`. The list comes from the changed non-test paths since the merge base (`followUpChecks` in `verify-plan.ts`): app runtime paths need `qa:smoke`, Natural and Live2D motion packages need `qa:test:model` with the rig configured, MMD body packages need `qa:test:model` with the MMD model configured and `qa:motion3d` identity runs, and `qa:motion3d` report rules need labelled inject cases.

When its steps pass, `--gate` runs the QA those paths need (`gateQaFor` and `gateQaCommand`) and shows each as a `qa` row in the summary:

- **smoke**, for app runtime paths: `pnpm qa:smoke`, on Linux inside a `qa:display` session named `verify-<pid>` that it stops afterwards. A failure fails the gate. Other platforms report it skipped.
- **model tests**, for motion paths: `pnpm qa:test:model`. The gate first makes the plan `qa:test:model` will make (`planGatedRun`, with `.env.qa` loaded), so it knows which gated files run. A pass meets a rule only when the files gated on that rule's variable ran: `AIRI_QA_RIG_FORBOOTH` for Natural and Live2D motion, `AIRI_QA_MMD_MODEL` for MMD body motion. A test failure fails the gate. When no gated file has its variables set, the gate reports it skipped without starting it; when a set variable names a path that does not exist, it fails the gate without starting it.
- **motion affected**, for MMD body paths: `pnpm qa:motion3d affected <merge base> HEAD`. The gate reads its `affected <base>..<tip>: <VERDICT>` line, because an error exits 1 or 2 like a verdict does. NOT AFFECTED meets the rule; AFFECTED or CANNOT TELL leaves the identity runs in the follow-up list. Output without a verdict line, or a verdict with another exit code, fails the gate. It reads commits, so uncommitted changes skip it.

A rule whose needs were all met leaves the follow-up list. `--dry-run` prints the QA commands without running them.

An empty scope reports `skipped`.

### Project policy

The lint step runs these checks from `project-policy.ts`, `utility-groups.ts`, and `verify-plan.ts`. They cover every change since the merge base, even when an earlier lint pass narrows the scope of the step's other commands. A dry run and a run without the lint step skip them.

A problem fails the step like any lint failure. Verify prints each problem, records the failure, skips the later steps, and exits 1.

An `upstream-sync` branch is exempt. The paths that the root README's support table marks Kept are also exempt, except their `AGENTS.md` and `CLAUDE.md` files.

| Area | Reads | Check |
| --- | --- | --- |
| Branch name | Current branch | The name is `username/<type>/short-name`. `main` and a detached `HEAD` have no branch name to check. |
| Commits | First-parent commits, without merges | Each subject is a Conventional Commit subject without gitmoji. |
| Agent files | Changed files | A nested `AGENTS.md` has a `CLAUDE.md` that holds only `@AGENTS.md`, and the reverse. |
| Agent commands | Added lines | An `AGENTS.md` lists no standard package command, inline or alone on a line of a fenced block. |
| READMEs | The `package.json` of a package or app when it is added, and its `README.md` when it changes or is deleted | A package or app has a README. |
| File names | New files | A script file in supported source has a kebab-case name. |
| Components | Changed files | A component with a script uses `<script setup lang="ts">`, unless the base already broke that rule. |
| Page layout | Changed files | A settings or devtools page uses the settings layout. See [Settings page layout](#settings-page-layout). |
| Protected files | Changed files | `scripts/package.json`, tracked WXT output, and edits to `.x18n/check-baseline.json` fail. |
| Root `dev` and `dev:*` scripts | Changed `package.json` | No command starts a `.cmd` shim or passes pnpm `--filter` or `-F`, also after other pnpm flags or a shell word such as `then`. An argument may name a `.cmd` file or quote such a command. |
| Comments | Added lines | Code has no `=====` divider comment, also in a Vue template. Four comment lines follow a bare `// NOTICE:`. |
| Durations | Added lines | Code has no `24 * 60 * 60 * 1000`. |
| Fonts | Added lines | No `package.json` adds `@fontsource`. A `.vue`, `.css`, or `.scss` file has no `@font-face`, Google Fonts URL, or literal `font-family`, except in a story or a `scenarios-*` package. |
| Audio | Added lines | A `.vue` file other than a story creates no analyser node. |
| Browser tests | Added lines | A test has no one-line fixed sleep. |
| UnoCSS attribute groups | Changed `.vue` files | A template gains no static attribute with a value that the root UnoCSS config turns into CSS, such as `px="2"`. Equal groups are counted over all changed files by tag, name, and value, so moved or split markup passes and an extra copy fails. Unchanged markup is checked again when the file's own script binds its tag to another component. |

These checks match common spellings and have limits.

- They do not follow a root script that calls another script.
- They cannot tell whether a NOTICE explains its workaround.
- They miss a divider of other characters, a reordered day constant, and a sleep behind a helper.
- They accept an attribute that HTML, SVG, or `v-motion` defines, or that the component declares or passes on as a prop. For a component, any HTML or SVG attribute name passes.
- They miss an attribute group on a component whose props TypeScript cannot read, such as a dynamic component, one that `app.component` registers, one that reads `$attrs` itself, or one that renders its slot in place of an element (`<Transition>`, `as-child`). They also miss a group without a value (`flex`), a bound one (`:px`), and one outside a Vue template. They do not check unchanged markup again when the component itself drops a prop, when a module that re-exports it changes, or when another local name stands between the import and the tag.
- They read only what Git would commit, so an edit to ignored WXT output passes.

#### Settings page layout

Every `.vue` file in the settings and devtools page folders counts as a page, except under `components/`. Two sources can set its layout, and each is checked separately.

| Source | Check |
| --- | --- |
| `<route lang="yaml">` block | It sets the settings layout. |
| `definePage` macro | It sets no other layout. |

Each source may keep only its own layout problem from the base. A renamed page counts as new, so it keeps neither.

The macro check follows literal computed keys and spreads of object literals. It rejects a layout value it cannot resolve. It can miss a layout behind a dynamic key or spread, an accessor, or a `meta` expression.

### Output, run logs, and waiting

Every run writes all output, its own lines and every command's, to a run log at `<git common dir>/airi-verify/runs/<run id>.log`, and keeps a run record beside it, `<run id>.json`, which says whether the run is `running`, `passed`, or `failed`. The newest 30 runs are kept.

On a terminal, command output also streams to the console. It is piped so the run log keeps it, so verify sets `FORCE_COLOR=1` for the commands unless `FORCE_COLOR` or `NO_COLOR` is already set, and tools that honor it keep their colors. Vitest still sees no terminal and leaves out its live summary; its plain reporter lines remain. When the output is not a terminal, as under an agent or a pipe, verify prints only its own lines: each step's scope, the last 60 lines of a failed command, the summary, the follow-up checks, and the log path. The run record keeps those lines as the run's report. A step that ran more than three commands summarizes them as a count.

`--detach` starts the same run in a detached process, prints its run id, and returns. `--wait [<run id>]` blocks until that run, or without an id this worktree's newest run, ends; then it prints the report and exits 0 when the run passed and 1 when it did not, so 2 stays a usage error of `--wait` itself. `--dry-run` writes no run record, so it does not combine with `--detach`. It waits at most `--timeout` seconds, 540 by default, which fits inside the 10-minute limit agent harnesses put on one tool call. A run still going exits 3; wait again with the same id. A run whose process died without recording an end exits 1 and names its log. `--wait` also works for a foreground run started elsewhere, such as one a harness put in the background.

Step history is separate from the last-pass record. Each completed step appends a record to `<git common dir>/airi-verify/runs.jsonl`, including failures and skips. Records contain `ts` (epoch milliseconds), `worktree`, `branch` (null for detached HEAD), `head`, `tree`, `scopeBase`, `mode`, `step`, `status` (`pass`, `fail`, or `skipped`; records written before 2026-11-17 can also say `cached`), `durationMs`, `commands` (argument arrays), and `files`. Records written before 2026-11-19 also carry the `waitMs` and `grant` of the removed CPU slot broker. Dry runs do not append history.

`pnpm verify --stats` reads history without running checks or changing last-pass records. It reports counts by status for each step and scope mode, failure rate, median and p90 duration, and the slowest five executed steps with their worktree and branch. Failure rates and duration distributions use executed passes and failures; cached and skipped steps contribute only to counts. `--since` accepts a positive integer followed by `ms`, `s`, `m`, `h`, or `d`. `--json` prints the summary as JSON. Malformed lines are skipped and counted, including malformed lines outside the requested time window.

Before an append, a history file larger than 5 MiB rotates to `runs.1.jsonl`, replacing the previous generation. Statistics read both generations. History write failures print a warning without changing check results. Set `AIRI_VERIFY_HISTORY_DIR` to use another history directory, such as a temporary directory for QA; this setting does not redirect last-pass records.

Exit codes: 0 every step passed, 1 a step failed, or a waited run failed or died, 2 usage error, 3 a waited run is still running.

## `pnpm private-data`

The fork is public, so the root `AGENTS.md` forbids private data in commits. This check enforces the part a pattern can find. It reads the login name, the first label of the host name, and the Git author email at run time, so the repository never names them. The two names match as whole words. It also flags Unix and Windows home folders, except those of the reserved `user` account (in any letter case on Windows), and paths under `/mnt`, `/media`, and `/Volumes`. It misses UNC home paths and a Unix home folder without a slash after the name. Only added lines count, so existing text fails only when a change adds it again.

- The `pre-commit` hook runs `--staged`. During a merge it checks only the identity, because upstream's additions name upstream contributors' own, already public paths.
- The `commit-msg` hook runs `--message`, skipping the `#` lines Git strips.
- `pnpm verify` runs `--diff` in its lint step.

A reviewed exception goes on the offending line and fails again on its expiry day:

```text
private-data-ok(<expiry YYYY-MM-DD>, <approving human>): <reason>
```

Exit codes: 0 no finding, 1 findings, 2 usage error.

## `pnpm test:run`

```bash
pnpm test:run                                  # every package, cached
pnpm test:run --force                          # every package, ignoring the cache
pnpm test:run --filter=@proj-airi/stage-ui     # one package
pnpm -F @proj-airi/stage-ui test:run           # the same suite without Turbo: no cache, no dependency build
pnpm test:root                                 # the tests that belong to no package
```

Every workspace package with tests has a `test:run` script and its own `vitest.config.ts`, in upstream's shape. The root `vitest.config.ts` holds only the `dev-tools` and `root-scripts` projects. `testsWithoutRunner` in `test-run-plan.ts` and its test fail when a tracked test file sits in a package without a `test:run` script, or outside every package and outside `scripts/`. `testRunExclusions` lists the packages whose tests are deliberately not run, with the reason.

Turbo runs one package at a time (`--concurrency=1`), so each package's Vitest process may use the whole machine. Measured on 2026-11-18, the full suite without the cache took 11 minutes this way and 6 minutes with three packages at once. Running packages side by side needs a worker share per process, and overlapping browser suites are unproven, so it is not the default.

The `test:run` task in `turbo.json` decides what the cache reuses:

- It depends on the build of each dependency (`^build`). A change to a dependency therefore reruns the tests of its dependents.
- Its inputs are the package's files, its `.env*` files, and the root files that package tests or configs load: root `.env*` except `.env.qa`, the root `tsconfig.json`, `uno.config.ts`, `vitest.dom-storage.ts`, and `vitest-isolate-host-session.ts`.
- A package whose tests read files of another package, or of the repository, has its own `<package>#test:run` task that adds those files as inputs: stage-ui reads stage-pages sources and lab-tools prompt fixtures, qa-tools reads lab-tools transcripts and some of the root developer tools, and i18n reads the root `README.md` and `docs/`. When a test reads a file outside its package that neither its own task nor a task it depends on hashes, add it to such a task. A declared workspace dependency alone does not show that the file is hashed; the resolved tasks do. stage-ui and the Minecraft integration also run the server runtime by path, so their tasks depend on `@proj-airi/server-runtime#build`, whose hash holds the versions that the runtime resolves.
- `turbo-inputs.test.ts` compares those reads with the files that a Turbo dry run hashes for the task and for the tasks it depends on. It leaves out tests under a path that the root README's support table keeps from upstream, but a file or a dependency of a kept package counts for the fork's tests like any other. It sees relative imports and `fs` calls in the test file whose path that file alone decides. It does not see a read inside a helper or another module, a path from a loop, a parameter or an imported constant, `import.meta.glob`, a URL that a browser test fetches, or a file that Git ignores. Declare those by hand. The root developer tools of qa-tools are the exception: the test follows the imports of the qa-tools tests through other modules, and fails when `turbo.json` lists a tool too few or too many.
- Turbo runs tasks in strict environment mode. `CI`, `NODE_OPTIONS`, and `TESTING_AUDIO_*` reach the tests and are part of the cache key. `NODE_COMPILE_CACHE` reaches the tests and is not. No other variable of your shell reaches a package test, so tests gated on a variable are skipped. See [Environment-gated tests](#environment-gated-tests).
- stage-ui also receives `XDG_CURRENT_DESKTOP`, as part of its cache key. Chromium chooses its font rendering from the desktop session, and the visual baselines were captured in a KDE session: without the variable, three of them differ in their text pixels. A run outside a KDE session fails those baselines, as it does without Turbo.

Turbo skips the tasks that depend on a failed build and runs the rest (`--continue=dependencies-successful`). It prints the output of the packages that ran and one line for each cache hit (`--output-logs=new-only`). Turbo's cache lives in the main worktree and is shared by every worktree.

## `pnpm check:bundle`

```bash
pnpm check:bundle                        # build the Electron app, then check it
pnpm exec tsx scripts/dev-tools/bundle-check.ts   # check the existing build in apps/stage-tamagotchi/out
```

The check starts from the module script in `out/bundle/renderer/index.html` and follows static `import` and `export ... from` statements through the emitted chunks. It skips dynamic `import()`, so it does not notice startup code that imports a 3D chunk dynamically. No chunk it reaches may contain three, which it recognizes by the `__THREE__` property that three sets when it loads. three-mmd, three-vrm, and Tres all import three, so the same marker covers them. No startup chunk may contain the motion library either, which it recognizes by the `airi-motion-library/` prefix of the library's format ids. The build writes no sourcemaps, so the check cannot name modules directly. It prints how many chunks and megabytes the main window reaches through static imports. A real start can load more. The [lazy 3D renderers ADR](../../docs/ai/adr/2026-11-04-lazy-3d-renderers.md) records why. The `airi/lazy-3d-renderers` ESLint rule reports static imports of the 3D libraries and renderers earlier, in the editor and in `pnpm verify`. It does not check dynamic imports either.

It also scans every `.js` file under `out/bundle/renderer` for the dev-only motion QA bridge: the `__airiMotionQa` global, `motion-qa:` Eventa contract ids, and `installMotionQaDispatcher`. Any match fails the check and prints the file, offset, and surrounding text. This is the only check that keeps the bridge out of production bundles.

It fails on any `.vmd`, `.vpd`, `.bvh`, or `.vrma` file in `out/bundle/renderer`. The app ships motion only as tracks of the curated motion library, which the build compiles into JavaScript chunks.

The check is a separate command because it needs an Electron build. `pnpm release` runs it after its app build.

## `pnpm release`

`pnpm release 2026.11.0` packages the Electron app for the machine it runs on and uploads the installers to a draft release on the fork's GitHub repository (`releaseRepository` in `apps/stage-tamagotchi/src/shared/release-repository.ts`). Run it once on Linux (deb and rpm) and once on macOS (dmg and zip). Windows releases are deferred.

Versions are calendar versions, `<year>.<month>.<n>`, tagged `v<version>`. They never collide with upstream's `0.x` tags, and a fork build always compares as newer than upstream. The version is injected at package time through `extraMetadata.version`, so a release needs no version-bump commit. GitHub creates the tag on the release commit when you publish the draft.

Before it builds, the command refuses to continue unless:

- you are on `main`, with no tracked changes, and `HEAD` matches `origin/main`;
- `GODOT4` names the Godot .NET editor (the `mono` build, at the version `global.json` pins as `Godot.NET.Sdk`), and its .NET export templates are installed under `~/.local/share/godot/export_templates/<version>.stable.mono/`;
- `dotnet` resolves an SDK that `engines/stage-tamagotchi-godot/global.json` accepts, since the Godot .NET editor does not bundle one (Fedora: `sudo dnf install dotnet-sdk-10.0`);
- `gh` is signed in;
- no published release has this tag, and an existing draft targets the same commit as `HEAD`.

It then checks the whole repository, not only a diff: `pnpm lint`, `pnpm typecheck`, `pnpm test:run`, `pnpm test:root`, and a clean-start smoke (through `pnpm qa:display run --` on Linux). `pnpm verify --gate` would check nothing here, because a release builds a `main` that matches `origin/main`, and the gate compares against `origin/main`. Then it runs the Godot export into `engines/stage-tamagotchi-godot/out/<linux|mac>`, the app build, the [bundle check](#pnpm-checkbundle) on that build, and electron-builder with `AIRI_REQUIRE_GODOT_STAGE=true`. Any failed step stops the release before upload. The first platform creates the draft; the second adds its files to it. `--dry-run` stops after the preflight checks above and runs nothing else.

The smoke starts the development build, not the installer. Before you publish the draft, install each installer on a real display and start it:

- Linux: `sudo dnf install ./AIRI-<version>-linux-x86_64.rpm` or `sudo apt install ./AIRI-<version>-linux-amd64.deb`.
- macOS: the build is ad-hoc signed and not notarized, so run `xattr -dr com.apple.quarantine /Applications/AIRI.app` after copying it from the dmg.

Then publish with `gh release edit v<version> --repo lschneiderny/airi --draft=false`. Installed Linux builds see the release through the updater. macOS builds cannot install unsigned updates, so their About page points to GitHub Releases instead.

On Linux, the packaging step sets `TMPDIR` to `node_modules/.cache/release-tmp` in the checkout and empties it before and after. The rpm step stages the unpacked app twice there, about 4 GB, which a RAM-backed `/tmp` with a user quota cannot always hold: on 2026-11-15 it failed with `Disk quota exceeded - copy_file_range` after an interrupted run left its copies in `/tmp`.

On Fedora, electron-builder's bundled `fpm` needs `libcrypt.so.1` to build the deb. Install `libxcrypt-compat` once if the deb step fails with `ruby: error while loading shared libraries: libcrypt.so.1`.

## `pnpm publish-update`

`pnpm publish-update --store <directory>` keeps installed Linux builds current from a feed that you host. It writes the `nightly` channel of an ergosphere-it release store. Serve that directory over HTTPS; the command does not upload it.

Set these variables. The feed address stays out of the repository:

- `AIRI_UPDATE_FEED_URL` and `AIRI_UPDATE_PUBLIC_KEY`: the feed and the key that the installed build was built with.
- `ERGOSPHERE_IT_SIGNING_KEY`: the private key of that public key. The smoke and the build start without it.

`HEAD` must match `origin/main`, and a detached checkout is fine. The command then does one of these:

| State of the store | Result |
| --- | --- |
| The channel does not serve this commit | Builds the workspace packages, runs the clean-start smoke, the app build and the [bundle check](#pnpm-checkbundle), then publishes the bundle. |
| The channel serves this commit | Signs the channel file again. Installed apps refuse a channel file 14 days after it was signed. |
| This commit was withdrawn with `ergosphere-it withdraw` | Nothing. The next commit on `main` is published. |

A bundle cannot replace Electron or the packages in `dependencies` of the app. The command fails when their locked versions differ from `installerModules` in `apps/stage-tamagotchi/native-version.ts`. Raise `nativeVersion` and update that record in one change, then install a new installer by hand. Two kinds of change are not detected, and also reach an app only with a new installer: the Godot sidecar, and workspace packages in `dependencies`.

`--dry-run` prints the decision and needs no signing key.

## `pnpm wt`

```bash
pnpm wt ls                                  # name, branch, idle time, uncommitted files, merged into origin/main, live processes
pnpm wt new my-feature                      # <repo>-wt/my-feature on <prefix>/feat/my-feature, then pnpm install
pnpm wt new my-feature --base <ref> --branch username/fix/x --no-install
pnpm wt new my-feature --qa                 # also .env.qa, pnpm qa:setup cubism, install check, one ready line
pnpm wt rm my-feature [--force] [--delete-branch]
pnpm wt gc [--days 14]                      # dry run
pnpm wt gc --yes
```

- `new` starts the branch from `origin/main` unless `--base` names another ref, and `ls`, `rm` and `gc` compare with `origin/main`. A clone without `origin/main` uses local `main`. `wt` does not fetch, so run `git fetch origin` first when `origin/main` may be old.
- The branch prefix comes from `git config airi.branchPrefix`, or else the OS user name.
- The live process count leaves out the caller: the shell and `pnpm` that run `pnpm wt rm <path>` name that worktree on their command line, so they and the pipeline they started do not count as work running in it. A process whose own command line names the worktree still counts.
- `new` refuses a worktree path inside the system temporary directory (`os.tmpdir()`). One install there takes about 144,000 inodes, and a tmpfs has a fixed inode table that every job on the machine shares.
- `new` links the new worktree's `.temp/qa` to the [QA store](../../packages/qa-tools/README.md#qa-store) after the install, when `AIRI_QA_STORE` is set in the environment or in the `.env.qa` of the checkout you run it in. A store that does not answer leaves `.temp/qa` local with a warning; it does not fail the command. `--no-install` skips the link.
- `new --qa` prepares a worktree for model-gated QA. It takes `AIRI_QA_MMD_MODEL` from the environment, or else from the `.env.qa` of the checkout you run it in, and refuses before creating anything when neither sets it or the file does not exist. After the install it writes `AIRI_QA_MMD_MODEL` to the new worktree's `.env.qa`, runs `pnpm qa:setup cubism` there, checks `node_modules/.modules.yaml`, and prints one `wt: ready ...` line. `--qa` cannot be combined with `--no-install`.
- `rm` refuses while any process still runs from the worktree. It also refuses for uncommitted files (`--force` overrides only this) and for a detached HEAD holding commits `origin/main` does not contain. If `git worktree remove` fails on long `node_modules` paths, it deletes the directory with extended-length paths and prunes.
- A worktree counts as merged when `git cherry origin/main HEAD` prints no `+` line, so `origin/main` holds each of its commits by hash or as a patch-equivalent copy. Rebase merges, the fork's only pull request merge, give every commit a new hash, so an ancestor check would never see a landed branch. `rm --delete-branch` deletes a merged branch with `git branch -D`, because `-d` refuses rebased copies, and keeps any other branch.
- `gc` removes a worktree when it is merged into `origin/main`, its directory is gone, or it is clean and has had no commit for `--days`. Removal deletes only the directory. Branches keep their commits.

## `pnpm dev:top`

```bash
pnpm dev:top                       # rollup per worktree and tool
pnpm dev:top --processes           # every attributed process
pnpm dev:top --json
pnpm dev:top kill <worktree>       # dry run
pnpm dev:top kill <worktree> --yes
pnpm dev:top kill <worktree> --orphans --yes
```

A process belongs to the worktree whose path appears in its command line, or else to its nearest ancestor's worktree. An orphan is a Node.js, Electron, or Godot process whose parent has exited. macOS and Linux reparent an orphan to PID 1, so a parent of PID 1 counts as exited there. A subreaper such as `systemd --user` adopts orphans under its own PID, and those are not flagged. `kill` stops each process tree once, from its top-most member. Windows stops the tree with `taskkill /T`. macOS and Linux have no tree kill, so `kill` signals the top member and every descendant in the snapshot, parents first. Right before each kill it re-reads the live command line, because Windows reuses PIDs. It never stops the tree it runs in.

## `pnpm qa:display`

```bash
pnpm qa:display up                          # headless 1920x1080 session named "qa"
pnpm qa:display up --name agent-2 --size 2560x1440
pnpm qa:display up --name two --outputs 2   # two outputs side by side, each of --size, for multi-display QA (kwin only)
pnpm qa:display up --windowed               # show the session as a window on your desktop
pnpm qa:display up --name ptt --portals     # KWin plus the desktop portal and KDE global shortcuts
pnpm qa:display up --name iso --no-activation   # a private bus that starts no service on demand
pnpm qa:display up --name x --compositor x11    # Xvfb with openbox
pnpm qa:display up --name s --compositor sway   # headless sway
pnpm qa:display up --name a --private-audio     # own PipeWire stack, null sink airi_qa as default
pnpm qa:display pointer 300 200             # move the session pointer
pnpm qa:display run -- pnpm qa:motion ...   # start the session if needed, then run inside it
eval "$(pnpm --silent qa:display env)"      # point the current shell at the session
pnpm qa:display shot .temp/qa/desktop.png   # capture the whole session display
pnpm qa:display status
pnpm qa:display down
```

A session is a `kwin_wayland --virtual` compositor with rootless Xwayland and a private D-Bus session bus. It runs as the transient systemd user unit `airi-qa-display-<name>.service`, so it survives the agent that started it, and `down` stops the compositor, its services, and the bus together. Clients render on the host GPU: Electron reports GPU compositing, WebGL, and WebGPU on the NVIDIA card through ANGLE. Their windows, focus changes, and pointer input stay inside the session. The bus is separate from the desktop's, so notifications, tray icons, and shortcuts from the app never reach the desktop. Services can still run inside the session. The private bus uses the standard session config, so when a client calls the name of an installed service, such as the desktop portal, the bus starts that service. Leaving out `--portals` does not prevent this. Use `--no-activation`, described below, when a run must not start such a service.

Every session also has a private runtime directory: `XDG_RUNTIME_DIR=<session dir>/runtime` (mode 0700), `XDG_DATA_HOME=<session dir>/data`, and `XDG_CONFIG_HOME=<session dir>/config`, where the session dir is `$XDG_RUNTIME_DIR/airi-qa-display/<name>`. The unit drops the host `WAYLAND_DISPLAY`, `DISPLAY`, `XAUTHORITY`, and the other desktop keys that the systemd user manager passes on. It sets the three directories before `dbus-daemon` starts, so D-Bus-activated helpers inherit them. Once the compositor is ready, the unit hands that compositor's display sockets to the private bus through `UpdateActivationEnvironment`. As a result, helpers such as `xdg-document-portal` and `gvfsd-fuse`, which the private bus activates, put their FUSE mounts under `<session dir>/runtime/doc` and `runtime/gvfs`, never at the user's `/run/user/<uid>/doc` or `/run/user/<uid>/gvfs`. KWin and every service read and write their configuration under the session dir, not in your home. The compositor's Wayland socket and sway's IPC socket live in the private runtime directory too. `down` lazily unmounts anything still mounted under the session dir, then removes it. It also removes the session dir of a unit that already stopped on its own, such as after a crash, so a dead session leaves nothing behind. `down` reads the unit's `ActiveState`: `inactive` and `failed` count as stopped, and any other state, `activating` and `deactivating` included, is stopped first. When systemctl cannot report the state, or the stop fails, `down` leaves the session directory and exits 1. `up` and `run` read the state the same way: they reuse a session whose unit is `active` or `reloading`, clear any other one as `down` does before they start a new one, and exit 1 without touching the directory when systemctl cannot report the state.

Every session also has a private system bus, so the app never reads the host system bus: no logind session or lock state, UPower, or NetworkManager of yours. `up` writes `<session dir>/system-bus.conf`, a minimal `<busconfig>` with `<type>system</type>`, one listen socket at `<session dir>/runtime/system_bus_socket`, no service directories (nothing activates on it), and an allow-all policy, which is safe because only the session's own clients can reach the socket. The unit starts this `dbus-daemon --config-file=<session dir>/system-bus.conf --fork --print-pid` before the session bus, records its pid in `<session dir>/system-bus.pid`, and exports `DBUS_SYSTEM_BUS_ADDRESS=unix:path=<session dir>/runtime/system_bus_socket` before it starts the session `dbus-daemon`. The session bus therefore inherits the private address and hands it to every service it activates, such as `xdg-desktop-portal` and its backends; the unit also sets it in the session bus activation environment through `UpdateActivationEnvironment`. No root is needed. Inside a session, `busctl --system list` shows only `org.freedesktop.DBus` and the session's own processes (KWin, plasma-keyboard, the portals, the app), so the app finds no `org.freedesktop.login1` and reports lock state through the session's ScreenSaver or `null`; lock QA owns a fake logind or ScreenSaver on the private buses, such as the [fake ScreenSaver](../../packages/qa-tools/README.md#fake-screensaver). `up` on a running session, `run`, and `status` fail with a restart hint when that daemon has exited or is a zombie (read from `/proc/<pid>/stat`, as for `--private-audio`). An env file without the private `DBUS_SYSTEM_BUS_ADDRESS`, as a session started by an older `qa:display` writes it, counts as not running. `down` stops it with the unit's cgroup and sends `SIGTERM` to it if it ever outlives the stop.

A session stays off your PipeWire graph. The unit also drops `PULSE_SERVER`, `PIPEWIRE_REMOTE`, and `PIPEWIRE_RUNTIME_DIR`, and `run` and `env` delete them from the client environment, so audio clients look only in the private runtime directory. What they find there depends on the audio mode:

| Audio flag | Private runtime directory holds | Use |
| --- | --- | --- |
| none (default) | no audio socket; KWin, the portals, and apps have no audio server | every agent run that needs no sound |
| `--private-audio` | the session's own `pipewire`, `wireplumber`, and `pipewire-pulse`, with the null sink `airi_qa` as default | agent runs that play, capture, or screen-share audio |
| `--host-audio` | your `pipewire-0`, `pipewire-0-manager`, and `pulse/native`, linked one by one | a person who wants to hear the session; agents never use it |

`--private-audio` starts the stack after the private bus and before the compositor, so KWin, the portals, and every client connect to it. The three processes use `<session dir>/state` as `XDG_STATE_HOME`, log to `<session dir>/<binary>.log`, and record their pids in `<session dir>/audio.pids`. `up` writes `config/wireplumber/wireplumber.conf.d/90-airi-qa-no-devices.conf`, which disables WirePlumber's ALSA, MIDI, Bluetooth, V4L2, and libcamera monitors, so the stack opens no hardware device and its only sink is the null sink. The unit then loads `module-null-sink sink_name=airi_qa` and makes it the default sink. Every `pactl` call is pinned to the private pulse socket through `PULSE_SERVER` and runs under `timeout 3`, so it can neither reach another server nor hang. Each step waits a bounded time: 5 seconds for the PipeWire socket, 5 seconds for pipewire-pulse to answer `pactl info`, and 10 seconds for WirePlumber to report `airi_qa` as the default sink. A step that gives up fails `up` with its reason and stops the session; `up` allows the stack 20 seconds beyond the usual startup time. The processes belong to the unit's cgroup, so `down` stops them with the session. `up` or `run` on a running `--private-audio` session whose stack process exited fails and names the `down` and `up` commands that restart it. Inside the session, `pactl info` reports `Default Sink: airi_qa`, and `pw-play --target airi_qa` plays without reaching your speakers.

`--compositor` picks the session type. A running session keeps its type. `up` fails until you run `down` when it asks for a different `--compositor`, for `--portals` on a session without portals, for `--no-activation` on a session that did not record that mode, or for an audio flag that differs from the running session's mode.

| Compositor | Starts | Sets | Deletes |
| --- | --- | --- | --- |
| `kwin` (default) | `kwin_wayland --virtual --xwayland` | `XDG_CURRENT_DESKTOP=KDE`, `XDG_SESSION_TYPE=wayland`, `WAYLAND_DISPLAY`, `DISPLAY`, `DBUS_SESSION_BUS_ADDRESS`, `DBUS_SYSTEM_BUS_ADDRESS` | `SWAYSOCK`, `HYPRLAND_INSTANCE_SIGNATURE`, `XAUTHORITY`, and the three audio overrides |
| `x11` | `Xvfb :<n> -screen 0 <W>x<H>x24` (first free display from `:90`) and `openbox` | `XDG_CURRENT_DESKTOP=Openbox`, `XDG_SESSION_TYPE=x11`, `DISPLAY`, `DBUS_SESSION_BUS_ADDRESS`, `DBUS_SYSTEM_BUS_ADDRESS` | `WAYLAND_DISPLAY`, `SWAYSOCK`, `HYPRLAND_INSTANCE_SIGNATURE`, `KDE_FULL_SESSION`, `KDE_SESSION_VERSION`, `XAUTHORITY`, and the three audio overrides |
| `sway` | `WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 sway -c <session dir>/sway.conf`, where the config sets only the output size | `XDG_CURRENT_DESKTOP=sway`, `XDG_SESSION_TYPE=wayland`, `WAYLAND_DISPLAY`, `SWAYSOCK`, `DBUS_SESSION_BUS_ADDRESS`, `DBUS_SYSTEM_BUS_ADDRESS`, and `DISPLAY` when sway started Xwayland | `HYPRLAND_INSTANCE_SIGNATURE`, `KDE_FULL_SESSION`, `KDE_SESSION_VERSION`, `XAUTHORITY`, the three audio overrides, and `DISPLAY` without Xwayland |

`run` and `env` apply both columns. They also set the session's private `XDG_RUNTIME_DIR`, `AIRI_QA_HOST_RUNTIME_DIR` (your own runtime directory, so `pnpm qa:display` still finds your systemd user manager from inside a session), and `AIRI_QA_DISPLAY=<name>` with the same name in `AIRI_QA_DISPLAY_SESSION=<name>`, the marker the host session guard reads. Clients keep your `XDG_DATA_HOME` and `XDG_CONFIG_HOME`. A client whose desktop file the session's portal must see installs it in `<session dir>/data/applications`. `run` starts the command through `systemd-run --user --scope` in the unit `airi-qa-display-<name>.run-<pid>.scope`, so the command and anything it leaves behind stay in a cgroup of the session; qa-tools reads only those cgroups when it lists processes. `down` first stops every `airi-qa-display-<name>.run-*.scope`, also when the session unit has already stopped, so such a leftover does not outlive the session. `run` exits with the command's exit code. SIGINT, SIGTERM and SIGHUP sent to `run` go to every process of its own scope through `systemctl --user kill`, SIGHUP as SIGTERM, and `run` keeps waiting until the command exits. Cancel `pnpm qa:display run` with SIGTERM: pnpm passes it on, so the command and everything in its run scope end, and the command's exit code comes back. Ctrl+C in a terminal signals the whole foreground process group, which includes the script. A SIGINT or SIGHUP sent only to the outer `pnpm` process does not reach the command: pnpm keeps running on a lone SIGINT and dies from a lone SIGHUP. `up` fails with `qa-display: <binary> not installed (run: sudo dnf install <package>)` when a binary the session needs is missing; `--private-audio` also needs `pipewire`, `wireplumber`, `pipewire-pulse` (`pipewire-pulseaudio`), `pactl` (`pulseaudio-utils`), and `timeout`. `--windowed` works with `kwin` only. `--outputs <n>` (1 to 4, `kwin` only) passes `--output-count` to KWin, which lays that many outputs of `--size` out side by side; the session records the count as `AIRI_QA_OUTPUTS`, and `up` on a running session with another count fails with a restart hint.

`--portals` (kwin only) runs KWin without `--no-global-shortcuts`, so KWin hosts KDE's global accelerator (`org.kde.kglobalaccel`) in-process through `libKGlobalAccelD`. After KWin is ready, it starts `/usr/libexec/xdg-desktop-portal` and `/usr/libexec/xdg-desktop-portal-kde` on the private bus. When `rpm -ql kglobalacceld kf6-kglobalaccel` lists a standalone `kglobalacceld` executable, that daemon is started there too. `up` seeds `config/kglobalshortcutsrc` with an `[ai.moeru.airi.dev]` group, the app id of a development build, that holds the QA push-to-talk trigger (`voice-push-to-talk=Ctrl+Shift+Space`). `up` returns only after the `GlobalShortcuts` portal and `org.kde.kglobalaccel` answer on the private bus. If they do not answer within 15 seconds, it stops the session and fails with the reason. The private bus D-Bus-activates the portal's helpers (`xdg-document-portal`, `xdg-permission-store`, `gvfsd`) from the system service directories inside the private runtime directory, and `down` stops them with the unit. The screen locker stays off (`--no-lockscreen`); lock QA owns `org.freedesktop.ScreenSaver` on the private bus instead. Clients that `run` started are not part of the unit; `down` stops their scopes before it stops the session.

`--no-activation` starts the session bus from a generated config, `<session dir>/session-bus.conf`, at the same private address. The config has `<type>session</type>`, no service directories, and no included files, so the bus finds no service file and cannot start a service on demand. A call to a name that nobody owns fails. Its policy lets every client of the session own names, exchange messages, and monitor the bus. The flag can be combined with every compositor and audio mode. It cannot be combined with `--portals`, which starts the portals itself.

Once this bus runs, the unit creates `<session dir>/no-activation`. `up` and `run` with `--no-activation` reuse a running session only when that record exists. The record is a file of its own because the `env` file also holds variables that the unit inherits. Without the flag, `up` and `run` reuse a `--no-activation` session as they do any other, and `status` prints `without service activation` for it.

The flag stops only automatic service activation. A process in the session can still start a service by hand and own any name, including a portal name. The flag does not isolate files either: a client can still open the user's files and the sockets in the user's runtime directory by path.

Real-pointer T3 runs such as `builtin:t3-touch` work inside the session: the QA tools inject pointer input through the session KWin's EIS interface, which the private bus exposes without an authorization prompt. They detect the session through `AIRI_QA_DISPLAY` and refuse to drive the cursor without it. See [Pointer platform preflight](../../packages/qa-tools/README.md#pointer-platform-preflight).

Agent QA commands that open app windows or read desktop sensors (`pnpm qa:smoke`, `pnpm qa:app run`, `pnpm qa:host smoke`, and `pnpm qa:kwin-probe` without `--bus`) refuse to start on Linux outside a live session. They call `requireQaDisplaySession(command, argv)` or `assertQaDisplaySession(command, allowHostSession)` from `qa-display-guard.ts`, which exits 2 with a message naming `pnpm qa:display run --` unless `AIRI_QA_DISPLAY_SESSION` names a session whose unit is active, whose private system bus still runs, and whose env file matches the client environment, `DBUS_SYSTEM_BUS_ADDRESS` included. The pure decision is `qaDisplayGuard` in `qa-display-plan.ts`. `--allow-host-session` is the explicit escape hatch for a person testing on their own desktop; agents never pass it. See [Linux host session guard](../../packages/qa-tools/README.md#linux-host-session-guard).

The `dev-tools` Vitest project and the `stage-tamagotchi` node project load `vitest-isolate-host-session.ts` before every test file. It removes `DISPLAY`, `WAYLAND_DISPLAY`, `SWAYSOCK`, `HYPRLAND_INSTANCE_SIGNATURE`, and `XAUTHORITY`, points `DBUS_SESSION_BUS_ADDRESS` and `DBUS_SYSTEM_BUS_ADDRESS` at a socket that does not exist, and sets `XDG_RUNTIME_DIR` to a fresh temporary directory. A test that needs a bus or display starts a private one and passes its address explicitly; an accidental default connection fails instead of reaching your desktop.

`shot` captures through Spectacle, which asks the session's KWin for the image, so it needs a `kwin` session. In `x11` and `sway` sessions it exits 2 with `qa-display: shot needs a kwin session; use a CDP screenshot`; capture there through CDP `Page.captureScreenshot`. App screenshots that T3 runs and Vishot take through CDP do not need it.

`pointer <x> <y>` moves the session pointer to an absolute position: through KWin's EIS with the qa-tools helper `packages/qa-tools/scripts/linux/kwin-pointer.py` on `kwin` (it prints the position read back from KWin), with `xdotool mousemove` on `x11`, and with `swaymsg seat - cursor set` on `sway`.

Startup failures name the unit. Read its log with `journalctl --user -u airi-qa-display-<name>.service`.

macOS has no headless display. There, `run -- <command...>` runs the command on your desktop under `caffeinate -di`, which keeps the display and the Mac awake, ignores the `up` flags except `--no-activation`, and exits with the command's exit code; `run --no-activation` exits 2 without running the command; `down` succeeds with nothing to stop; every other command exits 2. This lets `pnpm qa:display run -- pnpm qa:bench` work unchanged on both platforms. The host session guard already passes on platforms other than Linux.

The session isolates the display, not the process environment. An app inside it still shares the user's files, network ports, and default profile. T3 runs already set their own profile through `APP_USER_DATA_PATH`. For other runs, set `APP_USER_DATA_PATH` to a scratch directory so the agent's app does not take the desktop instance's single-instance lock.

## `pnpm qa:mac`

```bash
pnpm qa:mac doctor                                  # check Apple Silicon, Tart, base VM, storage, and stale VMs
pnpm qa:mac setup [--force] [--no-suspend]          # one-time pull, polish, and suspended snapshot of airi-qa-base
pnpm qa:mac run --scenario smoke                    # hybrid CDP + native AX/screencapture check on packaged AIRI.app
pnpm qa:mac run --scenario install-launch           # black-box LaunchServices install and launch check (no CDP)
pnpm qa:mac run --scenario diagnostics-cli          # codesign and packaged airi-diagnostics CLI check
pnpm qa:mac run --dmg apps/stage-tamagotchi/dist/AIRI-*.dmg --script ./check.sh
pnpm qa:mac status
pnpm qa:mac down                                    # stop and delete ephemeral QA VMs (keeps the base VM)
```

`qa:mac` runs packaged macOS QA inside a disposable Apple Silicon macOS VM managed by Tart (`openai/tools/tart`) over Apple `Virtualization.framework`. It refuses non-`darwin` and non-`arm64` hosts with exit 2.

`setup` clones `ghcr.io/cirruslabs/macos-golden-gate-base:latest` into the local base VM `airi-qa-base` (configured to 4 vCPU, 4096 MB RAM on 16 GB hosts or 6144 MB on 24 GB+ hosts, and `1440x900` display), then boots it once offline to run `packages/qa-tools/scripts/macos/base-polish.sh`. That polish step disables saved-state window restore for Terminal and Finder, writes `ScreenCaptureApprovals.plist` for `tart-guest-agent` so `screencapture` never raises a modal picker prompt, disables Ethernet, and confirms `/Applications/AIRI.app` is absent. AIRI starts uninstalled and ungranted in TCC on every test run. Unless `--no-suspend` is passed, `setup` then boots the polished base VM once more with `--suspendable` and saves a logged-in RAM snapshot (`state.vzvmsave`) so clones resume in seconds instead of cold-booting.

Each `run` acquires an atomic single-VM host lock, reaps any orphaned `airi-qa-ephemeral-*` VM whose owner process exited or whose lease expired, verifies free space on the Tart storage volume, clones the base VM via APFS Copy-on-Write (`tart clone`), and starts it headlessly (`--no-graphics --no-clipboard --no-audio` by default; pass `--windowed` or `--audio` to opt in). Apple `Virtualization.framework` encrypts `state.vzvmsave` with a Secure Enclave key, so restoring a suspended clone fails with `VZErrorDomain Code=12` whenever the host screen is locked or after a host macOS update; `run` detects that automatically, discards the clone's saved state copy, and falls back to a clean cold boot while keeping the base VM snapshot intact. Network isolation uses `packages/qa-tools/scripts/macos/net-blackhole-launcher.py`, which passes a dead `AF_UNIX` `SOCK_DGRAM` socketpair via `--net-fd` so no packets reach the internet, LAN, or host TCP/IP without root or `pfctl`. The launcher also runs `tart` in its own process group and watches `stdin` for EOF so an abrupt parent exit (including `SIGKILL`) stops the VM process group automatically.

File transfer uses Apple VirtioFS (`--dir=in:<staging>:ro` and `--dir=out:<outDir>`), never host `hdiutil` attachments. When `--dmg` is passed, `hdiutil attach` runs inside the disposable guest only. Commands run in the guest's logged-in Aqua session through `tart exec` (virtio-vsock) via `packages/qa-tools/scripts/macos/guest-runner.mjs`. Native desktop inspection uses direct ApplicationServices `AXUIElement` (`packages/qa-tools/scripts/macos/ax-macos.py`) and CoreGraphics pointer input (`packages/qa-tools/scripts/macos/mac-pointer.py`), avoiding AppleEvents prompts.

Scenarios:
- `smoke` (default): installs the staged `.app` or `.dmg` into `/Applications/AIRI.app`, checks `codesign` and `airi-diagnostics version --json`, launches through LaunchServices (`open -n --env APP_REMOTE_DEBUG=true ...`), verifies WebGL 2.0 over Apple Paravirtualized Metal, fails fast if the app process exits during startup or logs a fatal main-process or renderer error, verifies the main window and menu bar tray item via `AXUIElement`, captures a desktop screenshot, and quits cleanly. Pass `--black-box` to omit `APP_REMOTE_DEBUG`.
- `install-launch`: launches via `open -n /Applications/AIRI.app` with no `APP_*` debug variables, verifies windows and tray presence via `AXUIElement`, dismisses `Welcome to AIRI` via `AXCloseButton`, captures screenshots, and quits cleanly.
- `diagnostics-cli`: checks `codesign`, `airi-diagnostics version --json`, and `airi-diagnostics summary` against an empty profile.
- `--script <file>`: stages and executes a custom script inside the guest after preflight and installation, with `AIRI_QA_MAC_IN`, `AIRI_QA_MAC_OUT`, `AIRI_QA_MAC_APP`, and `AIRI_QA_MAC_BLACK_BOX` set.

Evidence (`report.json`, `app.log`, `tart-run.log`, and PNG captures) lands in `--out` (default `.temp/qa/mac-<timestamp>-<name>`). When a scenario fails inside the guest, `guest-runner.mjs` captures `failure.png`, `failure-ps.txt`, and `appLogTail` into `report.json`; when `--timeout` fires on the host, `qa:mac` captures `timeout.png` and `timeout-ps.txt` and writes a host-side `report.json` before tearing down the VM. On exit, timeout, or signal (`SIGINT`, `SIGTERM`, `SIGHUP`), `run` stops and deletes the ephemeral clone, removes its staging directory and lease, and releases the lock. If the process is killed with `SIGKILL`, the launcher's `stdin`-EOF watchdog stops the VM process group and the next `qa:mac` invocation or `pnpm qa:mac down` deletes the stopped clone and staging files.

Optional `.env.qa` or shell overrides: `AIRI_QA_MAC_HOME` (sets `TART_HOME`, useful to store the 40 GB base VM on a secondary APFS volume), `AIRI_QA_MAC_TART` (explicit path to `tart`), `AIRI_QA_MAC_BASE`, `AIRI_QA_MAC_CPU`, `AIRI_QA_MAC_MEMORY_MB`, `AIRI_QA_MAC_DISPLAY`, and `AIRI_QA_MAC_MIN_FREE_GIB` (default 20).

## `pnpm qa:kwin-probe`

```sh
pnpm qa:display run --name kp -- pnpm qa:kwin-probe --seconds 15
pnpm qa:display run --name kp -- pnpm qa:kwin-probe --cursor   # also stream the pointer position
pnpm qa:kwin-probe --bus "unix:path=$XDG_RUNTIME_DIR/airi-qa-display/kp/bus"   # an explicitly chosen bus
```

The probe refuses to run on an inherited desktop bus, because the bridge reads the active window as soon as it loads. Before loading anything, it needs an explicit `--bus <address>` or the shared host session guard (`assertQaDisplaySession` in `qa-display-guard.ts`): `AIRI_QA_DISPLAY_SESSION` must name a running qa:display session whose recorded bus, display, and runtime variables equal the inherited ones. Otherwise it exits 2 and names `pnpm qa:display run --`. `--allow-host-session` is the guard's escape hatch for a person; agents never pass it.

The probe runs the Linux desktop KWin backend (`apps/stage-tamagotchi/src/main/services/linux-desktop/backends/kwin/`) outside Electron. It connects to the selected bus, loads `airi-desktop-bridge-<pid>` (and `airi-desktop-cursor-<pid>` with `--cursor`), and prints one JSON line per `Hello`, `Active`, `OwnWindows`, and `Cursor` message for `--seconds` (default 10, from 1 to 3600). `Active` lines replace the window caption with `captionLength`. Afterwards it unloads the scripts, asks KWin `isScriptLoaded` for both names, and prints `scripts-unloaded: true`. It exits 1 with `scripts-unloaded: false` when a script is still loaded, and with `scripts-unloaded: unverified` when KWin has no owner or does not answer. Ctrl+C or SIGTERM ends the run early with the same cleanup.

Script files live in `$XDG_RUNTIME_DIR/airi-kwin/`, which each QA session keeps private. On start, the probe unloads and deletes the scripts of any dead process found there, so a probe killed with SIGKILL is cleaned up by the next one in the same session. Without a KWin on the bus, it exits 1 with `bridge failed: org.kde.KWin has no owner`; a bridge that never says `Hello` fails after 2 seconds. A bad argument exits 2.

The backend imports its compositor scripts with Vite's `?raw` suffix, so the probe registers a small Node loader hook for those imports.

## `pnpm dev:top`

`pnpm dev:top` lists the dev processes of every worktree with their memory and CPU. `pnpm dev:top kill <worktree>` is a dry run unless `--yes` is passed, and `--orphans` limits it to orphaned processes. Each kill re-reads the live command line first.

## Moving the repository to a Dev Drive (Windows 11)

A Dev Drive is a ReFS volume that Microsoft Defender scans in performance mode. It cuts the scanning cost of `node_modules` across many worktrees. These steps need an administrator shell and a pause in all dev work.

1. Stop every dev process. Check with `pnpm dev:top`.
2. Create the Dev Drive (at least 50 GB): Settings, System, Storage, Advanced storage settings, Disks and volumes, Create Dev Drive. Choose a new VHD or free space. This guide assumes drive `D:`.
3. Confirm the drive is trusted, so performance mode applies:
   ```powershell
   fsutil devdrv query D:
   fsutil devdrv trust D:   # only if query reports it untrusted
   ```
4. Put the pnpm store on the same volume. pnpm hardlinks only within one volume and copies otherwise:
   ```powershell
   pnpm config set store-dir D:\.pnpm-store --global
   ```
5. Move the main checkout, then repair the worktree links. Linked worktrees are disposable, so recreate them rather than moving them:
   ```powershell
   robocopy C:\Users\user\projects\dtuber D:\projects\dtuber /E /MOVE /XD node_modules
   cd D:\projects\dtuber
   git worktree prune
   pnpm install
   ```
   Recreate each worktree you still need with `pnpm wt new <name> --branch <existing-branch>`. A branch that already exists needs `git worktree add <path> <branch>` instead, followed by `pnpm install`.
6. Exclude `D:\` in Indexing Options, so Windows Search stops crawling `node_modules`.
7. Turbo's cache lives in the main checkout's `.turbo/cache`, so it moves with step 5.
