---
name: motion-qa
description: Run motion, emotion, or idle QA, including headless MMD checks and motion scores, the headless Live2D rig, rendered Electron scenarios, motion review, turning a scene's marks into issues, and asking the owner whether a fix removed a fault with a fix review.
---

# Motion QA

For required checks by change type, see the [testing guide](../../../docs/ai/context/testing.md).

Run `pnpm qa:doctor` first. Resolve reported failures before starting a check. Doctor reports setup problems and never fixes them. In a fresh worktree, run `pnpm qa:setup cubism` first: it downloads Cubism Core into the desktop app without launching it.

Check doctor's `pointer-platform` row before rendered pointer QA. Cursor parking and stage hit-test readback acceptance are Windows-only. On Linux, `pnpm qa:display pointer <x> <y>` moves the pointer inside the QA display through the session KWin's EIS (run doctor inside the session to check its prerequisites). CDP pointer moves do not measure the stage hit-test readback. On Linux Wayland the app uses the classic window with click-through disabled, and the polled cursor can stick stale (#2521). Do not present these degraded conditions as Windows pointer acceptance.

## Commands

```bash
pnpm qa:doctor
pnpm qa:live2d-rig [--emotion angry] [--band strong] [--seed 1] [--out <trace.json>]
pnpm qa:live2d-rig --idle <seconds> [--rig <folder>] [--pep 0] [--hz 60] [--seed 1]
pnpm qa:live2d-mind act [--mode idle] [--seconds 300] [--play <act>@<seconds>]... [--out <dir>]
pnpm qa:live2d-mind pace [--seeds 1-100] [--minutes 10] [--out <report.json>] [--compare <report.json>]
pnpm qa:motion3d run --model <pmx> --scenario <id> --seed <n> --out <dir>
pnpm qa:motion3d clearance (--models <dir> | --list <file>) --out <dir> [--compare <clearance.json>]
pnpm lab:motion3d gate <run dir>...
pnpm lab:motion3d report <topic> <run dir>...
pnpm lab:motion3d hands --model <pmx> --out <dir>
pnpm lab:motion3d review findings <scene id> [--store <dir>] [--run <run dir>]
pnpm lab:motion3d review fix <run before the fix> <run after the fix> --issue <number> [--fault "<the owner's words>"] [--store <dir>]
pnpm lab:motion3d review answers [--store <dir>]
pnpm qa:stage measure | gate | capture ...
pnpm qa:host smoke
```

Live2D has a headless runner but no statistical gate. `pnpm qa:live2d-rig` runs one emotion trial through the Natural driver on the ForBOOTH rig and Cubism Core in Node and prints the samples, moving channels, trace hash, and speed. Use it to check that a Natural or Live2D motion change still drives the rig; `pnpm verify --gate` runs the rig test through `pnpm qa:test:model` when `AIRI_QA_RIG_FORBOOTH` is set. For a change to Live2D idle motion or physics, run `pnpm qa:live2d-rig --idle 300 --rig <folder>` at the base and the tip on each rig the change targets, and report the head moves per minute, their median size and small share, the head excursions and returns, and the picture's quick reversals. Leave a rig's excursions out of conclusions when its `headCoverage` lists a gap, and review that rig's playback instead; the [qa-tools README](../../../packages/qa-tools/README.md#live2d-idle-on-screen) defines the fields. To show a Live2D change working in the app, use `qa:app` or the `airi-qa` MCP server with a Live2D model. Whether it looks natural goes to [motion review](../../../docs/ai/context/testing.md#motion-review) and never blocks landing.

`pnpm qa:live2d-rig --idle` runs no idle acts. For a change to Live2D idle acts, their weights, or their pacing, run `pnpm qa:live2d-mind`, which lets the production character mind start them on the headless rig. Use `act` to see what started, its origin and its rig output beside the base idle, and `pace` at the base and the tip with `--compare` for starts, waits and short repeats over seeds 1 to 100. The [qa-tools README](../../../packages/qa-tools/README.md#live2d-idle-acts-through-the-mind) defines the fields.

For the MMD desktop stage, `pnpm qa:stage measure` records window/desktop frame-budget pairs and `pnpm qa:stage gate <json>...` judges `stage-walk-skate`, `stage-arm-penetration`, `stage-frame-budget`, `stage-gesture-walk`, and `stage-action-preempt`. `pnpm qa:stage capture --port <cdp port> --scenario idle --seconds 30 --out <dir>` records final MMD bones, shots and a contact sheet; `walk` needs stage mode and `attach` records without cues. Capture requires the Natural MMD driver, established by MMD diagnostics, not the Live2D fields of the motion QA bridge. Run measurements and captures inside the isolated QA display on Linux, with a temporary profile; stop the app and display afterward. A measurement moves the real OS cursor and needs a quiet, undisturbed desktop. See the Stage gates section of the qa-tools README.

For MMD body motion without the app, `pnpm qa:motion3d run --model <pmx> --scenario <id> --seed <n> --seconds <s> --out <dir>` runs the real MMD adapter in Node; a seed gives byte-identical traces. `pnpm lab:motion3d gate <run dir>...` judges runs against `mmd-motion-quality`; `pnpm lab:motion3d report <topic> <run dir>...` runs a topic report (`gaze-order`, `gesture-timing`, `emotion-table`, `cue-body`, `ownership`, `turn`, `pops`, `idle-acts`, `walk-form`, `rest`) that judges its criteria; `verdicts` lists every verdict with its failing lines. To show a change left a scenario alone, run it at both commits and `pnpm qa:motion3d diff <run> <run>` must print `IDENTICAL`. `frames` and `clip` render stills and video of the posed mesh for review: scores never prove naturalness, and the grey mesh shows no face, hair or cloth. Add `--focus leftHand` or `--focus rightHand` for a close-up; in the whole-body view a hand is a few pixels. After a change to the hand, wrist or finger write, the hand calibration or a hand shape, run `hands` at the base and at the tip on at least four rigs (including one with bare arms) and compare the sheets cell by cell; report what changed, not only that they rendered. To see whether the arms pass through her clothing, run `pnpm qa:motion3d clearance` over a folder of models at both commits and pass the base's `clearance.json` to `--compare`; it counts centreline crossings only. A change to the body model, the arm rest pose, the arm guard, or the collisions between arms and garments must pass the limits in `docs/ai/context/testing.md`. Model-gated tests run through `pnpm qa:test:model`. Runs, scenarios and diffs: `packages/qa-tools/README.md`; gates, reports and rendering: `packages/lab-tools/README.md`.

The clip gates use two scenarios against an app attached with `--port`, with the clip imported for the mounted model: `pnpm qa:stage measure --mode desktop --port <cdp port> --scenario gesture-walk --clip <upper clip> --out <json>` loops an upper clip over a walk (at least 10 s of walking with the clip, whatever `--seconds` says), and `--scenario action-preempt --clip <full clip>` plays a full-body clip while a goal is pending. The committed records are `packages/qa-tools/fixtures/stage/task-16-gesture-walk-chisa.json` and `task-16-action-preempt-chisa.json`. Model-eval scores clip actions with `pnpm lab:model score <transcripts.jsonl> --exposed-actions <label:kind,...>`.

Clip QA kit for a real-surface MMD run:

- A fresh profile has no stance slots. To test sitting, import a sit clip and assign it to the model's `sit` slot first; otherwise the director reports `no-sit-slot`.
- Clips start unexposed and unlabeled. Label and expose them (settings table, or `setCuration` in the `mmd` store) before testing ACT `action` or `perform_action`.
- A QA override of the desktop activity sensor must read idle without away: use an `idleSeconds` value such as 60. A value under 10 s counts as active input (`watching`), so the director never sits; a value over 300 s reads away, and the director refuses every action as `asleep`.
- CDP input (`Input.dispatchMouseEvent`) does not reset the OS idle timer. On an untouched host, keep the activity sensor fresh with the override, or long runs drift into away.
- Chat-window probes must use the real send path: type into the chat-floating composer or call `useChatStore().send` in that renderer. Never use `chat.ingest` or a tool's `execute` there. Those are renderer-local; the composer's `send` routes the turn to the synced leader (the stage window on the desktop stage), which owns the tool executors and the ACT listener. A probe that skips the leader reports a false failure. Prefer `pnpm qa:app run --model <path> --script <replay json> --say <text> --expect act,tts` over hand-written CDP glue: it launches a temporary profile, seeds onboarding and the `qa:llm` replay provider, sends through the composer or the bridge `chatSend`, waits for named bridge events (`act`, `expression`, `tts`, `turn`; `clip` is not recorded yet), and prints one JSON summary. Use `--dry-run` to inspect the plan without launching.

Set `AIRI_QA_RIG_FORBOOTH` to the local ForBOOTH rig directory for `qa:live2d-rig`, and `AIRI_QA_MMD_MODEL` to a local PMX or PMD model for `qa:test:model`. Keep local `AIRI_QA_*` values in the ignored repo-root `.env.qa`; every qa-tools command loads it, and shell values take precedence. Set `AIRI_QA_CUBISM_CORE` when the core is not at the current checkout's default path. The bridge is enabled only when the build is development and both `APP_REMOTE_DEBUG=true` and `APP_MOTION_QA_BRIDGE=true` are set. Rendered runs use `APP_USER_DATA_PATH` for a temporary profile. Do not reuse a personal Electron profile.

On Linux, start every command that opens the app, including `qa:stage measure`, `qa:app`, and `qa:host smoke`, through the headless QA display so the user can keep working:

```bash
pnpm qa:display run -- pnpm qa:stage measure --pairs <n> --profile <profile dir> --out <json>
pnpm qa:display down
```

The session is a GPU-accelerated KWin compositor with its own Xwayland and D-Bus bus, run as a systemd user unit, so nothing reaches the user's desktop. Use `--name <name>` when another agent's session may be running, and stop your own session when you finish. `pnpm qa:display shot <file.png>` captures the whole session display when CDP screenshots are not enough. Details: [`scripts/dev-tools/README.md`](../../../scripts/dev-tools/README.md#pnpm-qadisplay).

Run `pnpm qa:host smoke` to compare a temporary Electron app's capability snapshot with the runner and observe host signals for 180 seconds. On native Wayland, pass `--expect-idle verified` or `--expect-idle unverified`, according to the machine's idle probe. Pass `--xwayland` to launch the XWayland backend; that flag requires a Linux Wayland session. The command tears down its app and temporary profile when it finishes.

## Finding the motion that looks wrong

Scores do not say which idle motion a reviewer dislikes. For that, use the Motion review section of the Natural motion lab ([stage-ui-live2d README](../../../packages/stage-ui-live2d/README.md#motion-review)): it mutes or solos each idle layer on the running model, captions what drives the head and the eyes, and records flagged moments with the 10 s that led up to them. Ask the user for the downloaded `natural-review-flags-*.json` before proposing a change to idle motion. Never run a capture or a gate with the review gains changed.

## From marks to issues

The owner marks what looks worst in a scene on the motion review site. The site reads its store from `AIRI_QA_STORE` and listens at `http://$AIRI_MOTION_REVIEW_HOST:$AIRI_MOTION_REVIEW_PORT/`; the [motion-review README](../../../apps/motion-review/README.md#usage) gives their defaults. Take the store and the address from these variables. `review scene` and `review fix` write only to a directory named `motion-review`: pass `AIRI_QA_STORE` itself when it names one, and otherwise `.temp/qa/motion-review` once `pnpm qa:setup store` has linked `.temp/qa` into the store. Each mark of the scene's latest session becomes one issue on `lschneiderny/airi`, so the scene's worst-first list is its open issues. You are done when every finding the command prints has one open issue that carries its key, and that issue holds the finding's place in the session.

1. Run `pnpm lab:motion3d review findings <scene id>`. Without an id it lists the store's scenes. The [lab-tools README](../../../packages/lab-tools/README.md#findings) explains each line of a finding.
2. When it prints `recording trace: none`, pass the run directory of that commit and seed with `--run`. When no such run exists, go on: the findings then have no reading, and each issue says so.
3. Take the findings in order. For a finding that names an open issue, comment on that issue. For a finding with `issue: none open`, create an issue with the label `needs-triage`. Two findings with the same key share one issue.
4. Write the comment or the body from the finding: the owner's mark first (the body part, the motion time, the word and the note as the owner gave them), then the scene id, the recording's commit and seed, the session and the place in it (`2 of 5`), then the finding as printed. Leave out the `recording trace` and `reference trace` lines, which are local paths. Write the scene id and the session exactly as printed: a fix review finds the owner's mark by them.
5. End a new issue's body with the finding's key alone in backticks, for example `motion-review:walk:0123456789ab:head`. The command finds an issue by that key, so an issue without it is filed twice.
6. Title a new issue with the scenario, the body part and the owner's word, for example `Walk: head looks jerky`. The candidates in a finding are every generator that can move the part. Name one as the cause only after the events and the reading of the window show it.
7. The command also lists open issues of the same scenario and rig whose body part the session does not mark. Leave them open and name them in your report to the owner.

A mark is filed the first time it is made; it does not wait for a second one. A fix review closes its issue, as the next section says.

## Fix reviews

After a fix for an issue that came from the owner's judgment, ask the owner whether the fault is gone with a fix review, not with a side-by-side clip. The motion review site shows the two recordings on sides without names, so the owner cannot judge the wrong side.

1. Run the scenario headless with the same model and seed at the commit before the fix and at the fix's commit, with `pnpm qa:motion3d run`. For the commit before the fix, use a worktree made with `pnpm wt new <name>`.
2. Run `pnpm lab:motion3d review fix <run before the fix> <run after the fix> --issue <number> --store <the store the owner's site reads>`. When the issue does not carry a `motion-review:` key, or its title does not say what the owner saw, add `--fault` with the owner's words as they gave them. The command refuses runs of two scenarios, seeds, rigs or warm-ups, and runs that hold the same poses. It prints the fault as the page will state it. When that is more or less than the fault this fix answers, make the fix review again with `--fault`, which replaces the marks, and remove the first one's directory while it has no answer.
3. Tell the owner that a fix review for the issue waits on the site, at the site's address followed by `#<fix review id>`. Never tell the owner which side shows which recording, and do not look it up for them: the page names the sides once the answer is saved.
4. Run `pnpm lab:motion3d review answers --store <the same store>` to read the answer. It prints what to do with each issue and changes none.
5. For "yes" on the recording after the fix, close the issue with a comment that names the fix's commit. For "partly", "no", or "gone" on the recording before the fix, leave the issue open and add the answer as a comment.
6. A mark on the recording after the fix is something the fix made worse. The command prints its key: comment on the open issue with that key or create one, as for a finding. A mark on the recording before the fix is something the fix made better; mention it in the comment.

An answer given after an earlier one was taken back was given with the sides named. Say so in the comment.

## When a motion will not come right

Before and after a change to MMD body motion, read the runs with `pnpm lab:motion3d realism <run dir>...` and compare the `manner` group first; the [lab-tools README](../../../packages/lab-tools/README.md#realism-against-human-motion) explains the reading. It informs and never gates, and nothing is tuned to move its numbers. Read the owner's judgment of the same motion too: `pnpm lab:motion3d review findings <scene id>` prints the marks on a scene (without an id it lists the scenes), and `pnpm lab:motion3d review answers` the answered fix reviews; the [lab-tools README](../../../packages/lab-tools/README.md#motion-review) explains both.

After three attempts at one motion that still fail its check or its review note, stop changing constants. Read the run with `realism` and against the reference clips (`pnpm lab:motion3d reference`), write down which features differ from people and why the recipe produces them, and file that as a review request in motion review, through a vault note, with the runs, the attempts and the readings: a question for a person, not another attempt. Then move on; the person's judgment decides what happens next.

## Required limitations wording

Every motion QA report and verdict must state:

> Scores prove direction, size relative to the recipe, release, and detectability above the rig's idle noise. They do not prove naturalness, which only motion review judges.

Naturalness is a person's call, made in motion review. When you look at frames or a clip yourself, report what you saw as an intent check (the change did or did not do what it meant to do), never as a review of how natural it looks. Never retune a motion score (`lab:motion3d gate` or a report), scorer constant, or Natural recipe to make a failing run pass; failures are findings.

## Heavy runs

Do not commit run output or rig, model, or core assets. `qa:bench` and `qa:stage measure` wait up to 30 minutes for a quiet host before they measure, and a measurement needs an undisturbed desktop.

For details, read [`packages/qa-tools/README.md`](../../../packages/qa-tools/README.md) for runs and diffs, and [`packages/lab-tools/README.md`](../../../packages/lab-tools/README.md) for the gate, reports, clips, and the matrix.
