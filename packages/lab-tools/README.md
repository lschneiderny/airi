# @proj-airi/lab-tools

## Purpose

This private, Node-only package holds research tooling: it measures and judges quality to inform tuning, and it never gates landing. It scores headless MMD body motion (`lab:motion3d`), evaluates LLM replies against the stage contract (`lab:model`), simulates the character-state core (`lab:character`), and compares Natural's head motion with reference video (`lab:natural`). The checks that prove a change works, including the headless runs that `lab:motion3d` scores, are in [`@proj-airi/qa-tools`](../qa-tools/README.md).

## Usage

Every root `lab:*` script runs from the repository root and loads the ignored repo-root `.env.qa`. Each command prints its own arguments.

| Command | Arguments | Results explained in |
| --- | --- | --- |
| `pnpm lab:motion3d` | `pnpm lab:motion3d --help`, `<command> --help`, `report <topic> --help` | The doc that the command's help names, under `docs/motion3d/` |
| `pnpm lab:model` | `pnpm lab:model help` | [Model evaluation](docs/model-evaluation.md) |
| `pnpm lab:character` | See [Character state simulator](docs/character-state.md) | [Character state simulator](docs/character-state.md) |
| `pnpm lab:natural` | See [Natural fingerprint](docs/natural-fingerprint.md) | [Natural fingerprint](docs/natural-fingerprint.md) |

To judge a body-motion change, produce a run with `pnpm qa:motion3d run`, then score it:

```bash
pnpm lab:motion3d gate <run directory>
pnpm lab:motion3d report <topic> <run directory> --json <verdict file>
```

A report that reads `gate.json` needs the `gate` run first. Read verdicts from the `--json` file with `pnpm lab:motion3d verdicts`, because a terminal or a pipe can cut a printed line. [Criterion reports](docs/motion3d/reports.md) holds the rules that all reports share.

## Adding a command

Add it to `src/t2-3d/cli/commands.ts` with a one-line summary and a doc in `docs/motion3d/`. The doc holds what the command reads, how to interpret it, and its limits, as they are now. What a change measured goes where [Results and handoffs](../../docs/agents/issue-tracker.md#results-and-handoffs) says.

## When to use

Use this package to score motion quality, compare LLMs or prompts, or simulate character state, when a decision needs a measurement. Results inform tuning; a failing verdict is a finding, not a blocked landing.

## When not to use

Do not use this package to prove that a change works before landing; use the deterministic checks in [`@proj-airi/qa-tools`](../qa-tools/README.md). Do not import it from product code. Its only exports are the review store's two modules, for the motion review site. Scores never prove naturalness, which stays a person's review.
