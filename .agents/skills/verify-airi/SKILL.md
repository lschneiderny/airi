---
name: verify-airi
description: Verify AIRI's Electron desktop UI on Linux with Vishot. Use for fresh-profile Chat drafts, Computer tools approval defaults and provider discovery, or to extend desktop verification with a real user journey.
---

# Verify AIRI desktop

Read the [feature map](features/README.md) before driving the app. This run covers the classic stage, floating Chat and Settings. For startup errors or replayed conversations see [scripted app sessions](../../../packages/qa-tools/README.md#scripted-app-sessions). The [phone web host](../../../apps/stage-web-host/README.md#the-bench) has a separate bench.

## Launch

Run from the repository root on Linux with a working [KWin QA display](../../../scripts/dev-tools/README.md#pnpm-qadisplay) and Bubblewrap (`bwrap`). On a fresh checkout run `mise install` and `pnpm install` first. Build the revision under test before capture. Finish the build before sharing its output between runs.

```sh
pnpm qa:setup cubism
pnpm -F @proj-airi/stage-tamagotchi build
pnpm -F @proj-airi/stage-tamagotchi exec install-electron
.agents/skills/verify-airi/run
```

The last command launches, checks, drives and closes one app. It prints the evidence directory and display name first. Each run gets a new QA display, empty `APP_USER_DATA_PATH` and network namespace. Electron and its renderer use port 6121 on private loopback. Vishot starts its own Electron process with ephemeral debug ports. Never attach to a running desktop or reuse a profile. The helper disables D-Bus service activation and directs XDG writes into the profile. Bubblewrap isolates IP networking. The app still has access to local files and filesystem sockets.

AIRI initializes its own storage. The scenario marks onboarding complete, reloads and waits for Open Chat to accept a click. No sign-in, API keys, terminal workspace or external database are needed. This fixture skips onboarding and leaves the chat provider unconfigured.

## Doctor

If a run looks wrong, check its `doctor.log` first. Run `pnpm --silent qa:doctor` for a read-only checkout diagnosis. The helper runs that check inside its own display so the stray-process and pointer checks apply there. Resolve any `FAIL` before driving. Missing optional rigs and a local QA store do not block these journeys.

The helper compares the renderer commit in `build-info.js` with HEAD. Rebuild after local edits, which the commit check cannot detect. In `actions.log`, require `Ready to open Chat`. The scenario compares Electron's app and profile paths with this checkout and the run's profile, then checks the stage button with a trial click. After capture, the helper checks for the private server start and a socket connection. That is transport evidence only. A debug socket alone says nothing about the UI. If readiness fails, inspect the last attempted action and rerun with a new profile.

## Drive

The [Vishot scenario](../../../packages/scenarios-stage-tamagotchi-electron/src/scenarios/chat-first-run.ts) runs all three recipes in order. It clicks `controls-island-chat`, finds the separate `#/chat-floating` window, types a draft, opens and dismisses Computer tools, clears the field and follows Open provider settings to `#/settings/providers`. It switches Deployment to Local and Cloud. Before each capture it checks that the native window is shown and unminimized. Match the images and action log to every entry point in the requested recipe.

For another journey, reuse the [Electron scenario helpers](../../../packages/scenarios-stage-tamagotchi-electron/README.md). Use window identity and visible controls. Keep each route in its own window. Wait for the preceding state to disappear and the next control to work before capture.

## Evidence

A successful `.temp/verify-airi/run-*` contains the checkout HEAD in `revision`, the renderer’s `build-info.js`, `doctor.log`, the Playwright and Electron trace in `actions.log`, six PNGs and `exit-code`. Record any uncommitted changes separately. Inspect each image at full size and pair it with the action and resulting state in the trace. Reject loading frames, wrong windows and unexpected errors. Check the [map](features/README.md) for the expected warning.

Use real clicks and typing for the behavior under test. Internal setters, test endpoints and forced navigation cannot prove those actions. Check side effects independently, such as reopening a saved value, reading a written file or checking a receiver's request log. Mock only an external system at its production boundary. For a dry run, compare files, requests or refs before and after to establish what actually happened. This offline run cannot prove delivery to a provider.

Report the command, exit status, feature IDs, entry points, observed results and artifact paths. Logs can contain private paths. Inspect images for private data before sharing. Keep raw logs and profiles local.

## Cleanup

Vishot closes Electron. On success or failure the helper stops only its named display and removes only its profile. Require `Cleaned up`, exit code 0 and six nonempty PNGs after return. If interrupted before cleanup, set `display` and `proof` to the exact values printed by this run. Check `pnpm qa:display status --name "$display"`, then run `pnpm qa:display down --name "$display"`. Require no output from `systemctl --user list-units --plain --no-legend "airi-qa-display-$display.run-*.scope"` before removing the run's `profile` subdirectory. Keep the evidence directory. Never stop processes by name or PID.

## Helpers

[run](run) is the executable entry point. Use `.agents/skills/verify-airi/run` again for another capture of the same build. It clears `ELECTRON_RUN_AS_NODE` so an editor shell launches Electron as an app. It sets `APP_IGNORE_FOCUS=1`, so the captures cannot establish native focus behavior.
