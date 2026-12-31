# Stage Tamagotchi

The Electron desktop app runs AIRI characters, chat, voice, and desktop tools.
Shared character behavior belongs in `packages/stage-ui`.

## Development

From the repository root, run `pnpm install`, then `pnpm dev:tamagotchi`.
Run `pnpm -F @proj-airi/stage-tamagotchi build` to build the app.
A development build shows the Vue DevTools button at the bottom edge of each window. Set `AIRI_VUE_DEVTOOLS=0` to leave it out, for example in a demo or a recording.

The root install builds shared packages and the desktop dependency graph, including the Terminal MCP service.
If you install with `--ignore-scripts`, run `pnpm build:packages` before typecheck, development, or build.
This generates the MCP package entry point and declarations. Do not copy `dist` from another worktree.

Responses SDK extensions come from the versioned patch in [`patches/README.md`](../../patches/README.md).
A fresh install applies it through `patchedDependencies`. Do not restore dependency files from another worktree.
If an installation has unexpected dependency bytes, preserve the evidence and reproduce with an isolated store and virtual store.
For example, run `pnpm install --frozen-lockfile --store-dir <empty-store> --virtual-store-dir <empty-virtual-store>`.
The root lint command runs Oxlint and ESLint. Their rule handoff is explicit, including with an external virtual store.

Desktop builds download model artifacts. They need network access and space for downloads, unpacked assets, and output.
Keep download caches and generated assets separate from frozen experiment evidence.

### Linux desktop file

On Linux, the XDG portals identify AIRI by its desktop file `ai.moeru.airi.desktop`, whose basename is the app id `ai.moeru.airi`. The deb and rpm packages install it in `/usr/share/applications`, because `desktopName` in `package.json` and `linux.syncDesktopName` in `electron-builder.config.ts` name it. The main process calls `app.setDesktopName('ai.moeru.airi.desktop')` at startup, and the installed entry shows AIRI and its icon in the application menu.

A development build has no installed desktop file and uses its own app id, `ai.moeru.airi.dev`. On Linux, it writes `${XDG_DATA_HOME:-~/.local/share}/applications/ai.moeru.airi.dev.desktop` at startup when that file is absent, and logs `Installed the development desktop entry <path>`. The entry runs the current Electron binary with the app path and is hidden from application menus. An existing file is never replaced, so delete it after you move the checkout. The separate id matters because a desktop file in your data home replaces a system one of the same name: with a shared id, the hidden development entry would remove an installed AIRI from the application menu. Development builds before 2026-11-15 wrote `ai.moeru.airi.desktop` there; if an installed AIRI is missing from the menu, delete that file and run `kbuildsycoca6` on KDE. Automated QA must set `XDG_DATA_HOME` to a private directory, such as the `<session dir>/data` of `pnpm qa:display`, so that a test run never writes to your data home.

Push-to-talk and other key-up shortcuts use the GlobalShortcuts portal on Wayland and XWayland (`src/main/services/electron/global-shortcut.ts`). Native X11 uses the uiohook driver and falls back to the portal when uiohook fails to load or start.

## Local model files

Sherpaw downloads remote model files into the app user data directory. The main
process serves installed files to the renderer through `airi-model`. The desktop
release bundles X-ASR through `airi-sherpaw`. Sherpaw settings control
remote downloads. The Resource Status Island shows transfer progress and errors.

## Desktop stage window

A Live2D, MMD or VRM character can live on a full-screen desktop stage instead of the classic 450x600 window. `src/main/windows/stage/` builds that host: one frameless, transparent, always-on-top window over the work area of the home display. With more than one display, the window follows her when she walks to another one (see [Display hand-off](#display-hand-off)). It stays out of the taskbar, is shown with `showInactive()` so it never takes focus, and starts click-through (`setIgnoreMouseEvents(true, { forward: true })`). The stage page (`src/renderer/pages/stage.vue`, route `#/stage`) captures the mouse only over her pixels. An MMD or VRM model stands in the stage world, which spans the work area. A Live2D model draws into a frame, a rectangle the size of the character height at three quarters its width, whose bottom edge stands on the bottom of the work area at her saved home (`src/renderer/composables/use-stage-frame-placement.ts`); she does not walk or travel between displays. Outside her padded placement rect, the answer is click-through without a read. Inside it, an asynchronous canvas alpha read decides, at most once per read interval (`src/renderer/composables/stage-click-through.ts`). The classic window (`src/main/windows/main/`) is unchanged.

`selectHostMode` (`src/main/windows/stage/mode.ts`) picks the host once per launch:

1. In a development build (`import.meta.env.DEV`, for example `pnpm dev:tamagotchi`), `AIRI_STAGE_HOST=window` or `AIRI_STAGE_HOST=desktop` overrides everything. Use it for QA runs, for example `pnpm qa:stage measure`. A production build ignores it and obeys the setting.
2. While the **Desktop stage (experimental)** setting is off (the default), the classic window. A Live2D user who never turns it on keeps the classic window and its input.
3. On Linux, the tested KWin Wayland and XWayland sessions and the tested EWMH X11 session are eligible for the desktop stage with Electron 43.7.6 or later. Isolated clean-start stage smokes passed in those sessions. The X11 host reported emulated click-through, and its Xvfb stage smoke needed SwiftShader because the virtual display has no GPU. Raw X11 and XWayland pointerdown and five-second rest-timing receipts were not retained, so those routing checks remain pending F3. Sway, Hyprland, GNOME and unsupported desktops use the classic window. The headless sway run verified geometry but could not verify foreground or idle. Hyprland has not had a live run. Linux has no forwarded click-through, so the stage page captures the pointer only while the desktop bridge emulates it (`clickThroughForward` is `degraded(linux-click-through-emulated)`), and lets every click through otherwise. Main offers once to relaunch into the classic window (`src/main/windows/stage/click-through-fallback.ts`) when the desktop bridge fails, when emulation is revoked, or when emulation is still not usable 15 seconds after the pointer first moves; an untouched pointer gets no offer.
4. A stage model that is not Live2D, MMD or VRM, or that has never been reported, gets the classic window.
5. Otherwise the desktop stage.

`bindStageWindowToDisplay` (`src/main/windows/stage/displays.ts`) keeps the window on the work area of the stage display. The stage display is the display the window is confirmed to cover. It is runtime state, never persisted, and `StageHostState.stageDisplayId` reports it. It is the home display at launch and after a display arrives or leaves (`display-added`, `display-removed`), so those changes bring the window home. A metrics change (`display-metrics-changed`), such as a panel or Dock height or a new scale factor, keeps the stage display while it is connected and resizes the window with its work area. The stage page then keeps her walk and her place while every display keeps its world x mapping, no ground line shrinks and she is within reach (`rowKeepsRoot` in `@proj-airi/stage-shared/stage-world`), as when only the floor moves, and teleports her home on the display the window covers otherwise. On Linux the window is resizable for that reason: on KWin Wayland the compositor places it and cannot resize a window whose size Electron pinned. It is frameless and click-through, so it offers the user no edge to resize it by. `electronStageMoveToDisplay` moves the window to another connected display without changing the home display: main places the window, waits until its rectangle is read back on the new work area, and re-applies click-through. After 1.5 s without that rectangle (`stageMoveTimeoutMs`) main places the window on the display it came from, and the returned state keeps the old `stageDisplayId`. On `powerMonitor` `resume`, main places the window on the stage display again when its rectangle differs.

### Display hand-off

She can walk from one display to another, and the one stage window follows her. [The display hand-off ADR](../../docs/ai/adr/2026-11-10-display-hand-off.md) records the design. `pnpm qa:stage handoff` crosses an MMD or VRM character in a two-output headless KWin session and judges it with the `stage-handoff` and `stage-walk-skate` gates. Since library travel, the gate fails on MMD foot contact, in raw model units against its 0.05 limits: the turn on the spot that starts a walk steps her root back by up to 1.6 units, and `stage-walk-skate` reads contact skate of 0.13 to 0.36 and a foot error up to 0.5 in turns and after the arrival turn. Each leg now ends only once she has settled, arrival turn included, so `arrived` passes on both formats. On VRM the planted feet hold to within 0.000004 m, and only the step back at the turn that starts a walk fails, by 0.11 to 0.13 m against the 0.05 limit ([issue 407](https://github.com/lschneiderny/airi/issues/407)). At the MMD window transfers themselves her root keeps its walking step and skate stays under 0.04. [Issue 406](https://github.com/lschneiderny/airi/issues/406) repairs the MMD contacts. The window follows her, and she is seen. On 2026-12-18 an MMD and a VRM character crossed and returned there, also to an output at 125% scale, a move the compositor refused was held and recovered, and a later crossing succeeded ([issue 375](https://github.com/lschneiderny/airi/issues/375)). No crossing has been run on physical displays yet, and that check is listed in the ADR.

- The stage page (`src/renderer/pages/stage.vue`) lays every display out on one world x axis with `layoutStageRow` from `@proj-airi/stage-shared/stage-world`. Neighbours are separated by a wing that no display shows. Her camera is the slot of the stage display, and her home is on the home display's slot.
- `useStageHandOff` (`src/renderer/composables/use-stage-hand-off.ts`) runs each frame. Once she has walked fully off the stage display, it invokes `electronStageMoveToDisplay` for the display she is heading to. The camera changes only when main confirmed the move, so her root, gait, and physics continue across the crossing. The pure decisions are in `src/renderer/composables/stage-hand-off.ts`.
- While no display shows her, the page lets every click through, and while the window moves it also hides the canvas.
- Hand-off is on only while there is more than one display and the host reports both `windowOrigin` and `cursorScreenPoint` as live. Otherwise she stays on the display the window covers.
- The cursor chase, the chat approach, `come_here`, `go_home`, the return home, and the Motion Lab's walk goal can cross. A wander and a drag stay on the display she is on.
- A move that main could not confirm turns hand-off off for 10 s (`stageHandOffHoldMs`) and, when no display shows her, teleports her to her home on the display the window covers. A teleport resets physics once: MMD rigid bodies, or VRM spring bones. The same teleport happens when the displays change and when main places the window by itself.
- A drag release on a display she walked to makes it the home display through `electronStageRehome`, which leaves the window where it is.
- A drag keeps her drawn rectangle on the work area (`dragRangeOf`), because a pose can be wider than the half width the ground line assumes.

The setting gates only this host: the transparent full-screen window, click-through, drag, locomotion, home persistence, and floating-chat anchoring. Pressing an MMD character and dragging moves her along the floor. A press on a Live2D character is a touch, so only the Controls Island grip moves her frame; the grip moves an MMD character too. Either release saves her home. Auto Hide, Keep on top and Center window in the Controls Island menu act only on the classic window; on the desktop stage they do nothing yet. MMD clips, curation, and the MMD body work in the classic window whether it is on or off.

Whichever window is built becomes `userFacingMainWindow`. The desktop stage must never be moved, resized, or focused, so every consumer checks `isStageWindow` (`src/main/windows/stage/identity.ts`):

| Consumer | Classic window | Desktop stage |
| --- | --- | --- |
| Single-instance guard (`src/main/app/single-instance.ts`) | Restores, shows, and focuses it. | `showUserFacingWindow` shows it inactive. |
| Tray Show, click, and double-click (`src/main/tray/index.ts`) | Restores, shows, and focuses it. | `showUserFacingWindow` shows it inactive. |
| Tray Adjust sizes and Align to (`src/main/tray/window-layout.ts`) | Resizes and moves it. | The items are hidden, and both actions return early. |
| `electronCenterMainWindow` (main and settings window invokes) | Centres it on its display. | `centerUserFacingWindow` returns its bounds without moving it. |
| Onboarding guard (`src/main/services/airi/onboarding/index.ts`) | Slides it beside the onboarding window. | Leaves it in place; it already covers the work area. |
| Floating chat (`src/main/windows/chat/anchor.ts`) | Attaches to its bounds as a native child window. | Attaches to her home rect on the home display (`createCharacterAnchor`), never to her live rect, also while she is on another display. |

The architecture and the removal condition for the classic window mode are recorded in [the full-screen stage ADR](../../docs/ai/adr/2026-10-31-fullscreen-stage-and-locomotion.md).

## Desktop stage settings

**Settings > Models** shows a **Desktop stage** section for a Live2D or an MMD model (`DesktopStageSection` in `packages/stage-ui`). It edits the stage config (`stage/config.json` under the user data directory) through the stage eventa contracts, which `setupWindowStageInvokes` registers on the settings window as well as on the classic window. Every config change is broadcast as `electronStageStateChanged` to each registered window (`createStageStateBroadcast`), because one window's eventa context emits only to its own renderer.

- **Desktop stage (experimental)** (`experimental` in the stage config, off by default) is the first control. While it is off, the section shows only this toggle, and `selectHostMode` builds the classic window. It is the only switch between the two hosts: while it is on, a Live2D, an MMD or a VRM model gets the desktop stage. It is saved through `electronStageSetExperimental` and applies at the next launch. When the next launch would build a different host than the running one, a **Relaunch to apply** button appears. An unsent chat draft is not carried across the relaunch: drafts live in memory (`windows/chat/index.ts`), and the button's description says so. This is the supported policy, not a gap to close.
- **Home display** calls `electronStageSetHomeDisplay`, which writes `homeDisplayId`, keeps every saved home x, and re-bounds the desktop stage window to the new display's work area at once, wherever she is; the stage page then teleports her to her home there. On a host with one display the control is disabled.
- **Follow me** (`followMe` in the stage config, off by default) shows for MMD only, because a Live2D character does not walk to the new home display. It is saved through `electronStageSetFollowMe` and applies at once. While it is on and hand-off is on, the stage page watches which display the cursor is on (`followCursor` in `src/renderer/composables/stage-hand-off.ts`). After 30 s on a display that is not the home display, the page makes it the home display through `electronStageRehome`. The window stays, her return home walks her there, and the window follows her. On a host with one display the control is disabled.
- **Character height** writes `stageCharacterHeight`, and **Roam**, for MMD only, writes `roamMode`, both in the `settings/mmd/performance` document; the stage page re-calibrates from them. The height also sizes a Live2D frame, so one control sizes her on the desktop stage whichever renderer she uses.
- MMD scale, position and rotation under the scene controls apply in the classic window only; the section says so. Live2D scale and position apply inside her frame, as in the classic window.
- Only a Live2D, an MMD or a VRM model can stand on the desktop stage. The stage pages record the stage model's renderer in the stage config (`activeRenderer`: `live2d`, `mmd`, `vrm`, or `other`). While it is `other` and the setting is on or the desktop stage is still running, the settings page shows "The desktop stage shows Live2D, MMD and VRM models; this model uses the classic window." `selectHostMode` enforces the same rule at launch. Switching between Live2D, MMD and VRM on a running desktop stage needs no relaunch: the stage loads the selected model, and all three keep the same saved home. A running desktop stage is never torn down: when its page reports `other`, the stage stays until the next launch, and the main process shows a native notice that offers **Relaunch into the classic window** (`src/main/windows/stage/leave-mmd-notice.ts`).
- The desktop stage page shows the Controls Island only. The hearing and resource status islands stay hidden there: the stage is a transparent, click-through window over the whole work area, so each island would need its own rect gate to keep desktop clicks working, and the same information is reachable from the Controls Island and the settings window. Revisit this if a desktop-stage user cannot tell that the microphone is live.

## Performance recording

The desktop app writes local performance records that `pnpm perf` reads. The **Record performance** setting controls the recorder. It is on by default in development builds and off in preview and packaged builds.

- In development builds, `AIRI_PERF_RECORD=1` or `0` overrides the setting, and `AIRI_PERF_DIR=<absolute dir>` names another data directory. Packaged builds ignore both variables.
- The data directory is `perf` under the Electron user data directory: `@proj-airi/stage-tamagotchi` in development and `ai.moeru.airi` in packaged builds.
- `raw/<sessionId>.<segment>.jsonl` holds raw records, with segments capped at 64 MiB. `raw/<sessionId>.live` names the recorder's pid while a session runs. `sessions.jsonl` holds one rollup row per segment and is append-only. `incidents/` holds JSON files for frame stalls, memory growth, and pegged CPU. `traces/` holds gzipped Chromium traces.
- Raw segments are removed after 14 days, and the raw total is capped at 1 GiB. Rollup rows are kept. Incidents older than 14 days are removed.
- **Capture Chromium trace (10 s)** writes `traces/<ISO start>.json.gz` and keeps the newest 5. A 10 s capture measured 87 to 192 MB before gzip. One 92 MB capture gzipped to 7.9 MB, so expect the size after gzip to vary. Traces can contain URLs, so keep them local.

Read the data with `pnpm perf`, described in the [qa-tools perf reports](../../packages/qa-tools/README.md#perf-reports). The design is in the [usage performance recording ADR](../../docs/ai/adr/2026-11-14-usage-performance-recording.md).

## Window history

**Record window history** in Settings > System > Developers saves changes to AIRI's own windows: opening, closing, moving, resizing, focus, visibility, pinning, loading, and crashes, the kind of page that a window goes to, the opening and closing of three kinds of dialogs, whether opening settings, showing the floating chat, and applying a window layout from the tray worked, and the arrangement of the displays. It is off in every build until the user turns it on, and it then stays on across restarts and updates. No environment variable or development default overrides it. The IO trace, performance, and analytics switches are separate.

- A page or a dialog of AIRI is stored only as a fixed name, such as `settings` or `unsaved-changes`. A segment holds no window titles, URLs, input, monitor names, or facts about other apps. A move is stored as its start and end, without the path. Its times can still show when AIRI was in use. The [window history format](../../docs/ai/context/window-history-format.md) lists every field.
- The files are in `window-history` under the Electron user data directory. AIRI keeps at most 14 days and 256 MiB, and removes the oldest segments first. It cannot remove copies that were made elsewhere.
- Turning recording on saves the choice first, and nothing is recorded before the choice is on disk. When it cannot be saved, recording stays off and the section says so, next to an earlier failure that it still shows. When recording then cannot start, AIRI saves the choice as off again.
- Turning recording off takes effect at once and keeps the saved history. The section shows that it is saving the choice until the choice is on disk. When it cannot be saved, the section warns that recording can start again with the next app start.
- **Clear** deletes the saved history after a second press and keeps the choice. If a file cannot be deleted, recording turns off and the section says so. Another attempt also goes through **Clear** and its second press. If the files are gone but the new recording cannot start, the section says that and offers to start it again.
- **Delete all data** in Settings > Data turns recording off and deletes the history, also when another part of that deletion fails. When some history is left, or recording can start again with the next app start, Settings > Data says so, and adds when other data is left too.
- **Mark window problem** in the tray and in the section saves the time and the state of every AIRI window at the press, with the kind of page and the open dialogs that the page reported before. It works while recording is off, and recording then stays off. It also works while the main window still loads, could not load, does not respond, or has crashed. Opening the tray can move the focus or close a popover, and the marker holds what is left then. After a mark from the tray, a notification says whether the marker was saved, and the section shows the result of the newest one. If the write of a marker has not begun after 10 seconds, for example because the disk keeps refusing earlier changes, the marker has failed. Once the write has begun, the result comes when the disk answers. **Clear** and **Delete all data** end the wait at once, also during the write, and the marker then counts as not saved. If the deletion fails, the marker can still be in the history. The section lists the newest 100 markers with the ID that `airi-diagnostics history --marker` takes. The list changes when a marker is saved, expires or is deleted, also while recording is off. When a part of the history cannot be read, it lists the markers that it could read and says that others can be missing. **Clear**, **Delete all data**, and the limits above remove markers too. After a **Clear** or **Delete all data** that worked, the list is also empty when the history folder was moved away before.
- **Window report** saves the time around a marker, or a time that the user chooses, as one JSON file. The dialog shows the whole report first, and the file has exactly the text that the user reviewed: main holds it, and the page can send only its ID. Nothing that happens after **Preview** is added. A report has offsets from the marker or the start by default, without dates, AIRI versions, or release IDs, and the file name holds no date either. The user can include them. Without them, only the commit names the build, when AIRI knows it. After a cancelled or failed save, the report stays for another try. It goes when the dialog closes, when another window previews a report, and with **Clear** or **Delete all data**. An open dialog then says at once that the report is gone, and drops the report, a private file in review, and the approvals. While one of these deletes the history, no window gets a report. A report of more than 4 MiB is refused, so choose a shorter time. The [report format](../../docs/ai/context/window-history-format.md#reports) lists its fields.
- **Private files** in the dialog of a previewed report adds a PNG image, a text log (`.log` or `.txt`), or a JSON Lines trace (`.jsonl`), one at a time and each at most 16 MiB. No report has a file by default, and AIRI suggests none.
  - The user picks a file in the native dialog. AIRI refuses links, animations, images above 8192 × 8192 pixels in all, and content that does not fit the extension. It also refuses a PNG with more than 16,384 parts, or with more than 16 MiB of data outside its picture, counted unpacked. The check of a PNG covers its parts, its checksums, and its metadata: AIRI refuses metadata with damaged fields or with bytes after its compressed text, and display settings that occur twice or have a length that the PNG format does not allow. The parts with the pixels have to follow each other and hold one compressed stream with nothing after it. AIRI unpacks that stream to count its bytes, and refuses an image that has more or fewer of them than a picture of its size, colors, and row order.
  - The dialog shows the whole text of a log or a trace. HTML and escape codes show as text, hidden characters show as codes, and a long text has several parts. For an image, it also shows metadata such as titles and camera data. AIRI does not decode the pixels for its check, so it does not notice every damaged image, or data inside the pixel stream or the display settings that the preview does not show. The copy keeps such data, because AIRI copies the original file unchanged.
  - The dialog calls the files "File 1", "File 2", and so on, in the order of their reviews. A file keeps its number through the approval, the list, and the results of a save, and no other file of the same preview gets it. The page never gets the name or the path of the original, and the numbers are in no report and no file name.
  - Only **Approve** adds the file. **Save as…** then writes the report and, in the same folder, an exact copy named `airi-window-report-image.png`, `airi-window-report-log.txt`, or `airi-window-report-trace.jsonl`, with a number when that name is taken. It never replaces a file there. The report does not mention the copies.
  - The report and each copy get their names only when they are whole, and only while AIRI still holds the report and the approval. A copy that already has its name stays. If AIRI ends during a save, a hidden `.airi-window-report-….tmp` file can stay in the folder, and it can hold the private content. A copy needs a drive with hard links, which FAT and exFAT do not have. There AIRI saves the report and says that it could not write the copy.
  - A save copies only the files that the list shows as approved at the press of **Save as…**. When AIRI gets no answer about an approval, it leaves the file out and says that the approval did not work.
  - AIRI refuses to save the report over a file that the user added to it, also when the dialog asked to replace that file, and also through a link or another name for it, or after a move on the same drive. This holds for rejected, removed and saved files too, until the report goes. When such a file is deleted, the drive can give its number to a new file, and AIRI then refuses that place too.
  - When the user closes the dialog, changes the time or asks for another preview before a save has ended, or when the report goes for another reason, AIRI drops the report and the copies that are not written yet. It still says what the saves wrote, by the numbers of the files and the names of the copies: in the dialog or in the section until the user dismisses it, or in a notification when the page is closed. AIRI keeps this only in the open window.
  - Main keeps the path and a hash of the reviewed content in memory, and no content. A file that changed after the review is not saved and needs another review. When a copy fails, for example because AIRI can no longer reach its file, the report and the other copies stay, the list says which one failed, and the next save tries it again.
  - Each approval counts for one copy. The files go with the report, so a new preview starts without any.
- The section shows a stop that could not finish the history, failed writes, lost changes, and the time range they cover. The recorder tries again by itself every 5 seconds.
- An update does not restart AIRI while a change to this setting or a deletion of the history is under way, or when one began after the click on the restart button. The update stays ready for another click, and `logs/updater-log.txt` has a line about it.

Main owns the state (`src/main/services/airi/window-history/index.ts`), and every window that shows the section shows the same state.

## Live inspection

The user can let programs of the same OS user read the current state of AIRI's windows for 15 minutes, also over SSH. The [live inspection protocol](../../docs/ai/context/window-inspection-protocol.md) defines what they can read and what ends a session. It is separate from window history: neither one turns the other on, and it works while recording is off.

- The tray menu has **Start live inspection**. During a session, it shows the local time of the end, **Renew live inspection**, which sets the end to 15 minutes from now, and **Stop live inspection**. Above the start and the renewal, it says that all programs of the user account get this access. Main alone runs these items, so they work while the main window still loads, could not load, does not respond, has crashed, or is closed. Until the windows of the app start have loaded, the menu has only these items, **Mark window problem**, and **Quit**. A notification says what each press did, and why a start or a renewal did not work.
- The section **Live inspection** in Settings > System > Developers has the same three actions, a countdown, and the reason why the last session ended. Every window that shows the section shows the same session. Main takes an action only from that page, in the window where settings show now.
- During a session, the section also lists AIRI's windows under **Screenshots**, each by its kind and a number. All of them are off when a session starts. A program can ask for a [screenshot](#screenshots-for-programs) of a selected window. The selection of a window goes when the window closes, reloads, or shows another page, and all go with the session.
- A session does not start behind a locked screen, or when AIRI cannot keep the access private, for example because others can write to its data folder or a drive ignores file owners. The section and the notification of the tray say which one it is.
- Some Linux desktops do not tell AIRI when the screen locks. The section and the menu then say so, and a session goes on behind a locked screen until its time is over.

Main owns the session (`src/main/services/airi/window-inspection/session.ts`). An update, a restart, or "Delete all data" ends it, and nothing starts it again but the user.

## Window history command

`airi-diagnostics` reads window history without starting AIRI, and it works while AIRI is open. During a [live inspection](#live-inspection), it can also [ask the running AIRI](#live-commands). It needs no source checkout and no Node.js installation. The command reads files in the [window history format](../../docs/ai/context/window-history-format.md).

| Platform | Command |
| --- | --- |
| Linux, deb or rpm | `airi-diagnostics` |
| macOS | `/Applications/AIRI.app/Contents/Resources/airi-diagnostics` |

On macOS, a link gives the command a short name. Choose a folder that is in your `PATH`:

```sh
ln -s /Applications/AIRI.app/Contents/Resources/airi-diagnostics ~/.local/bin/airi-diagnostics
```

An AIRI installed before this command existed needs a new installer once. A bundle update cannot add the command. Later bundle updates also update its code, where AIRI updates itself.

| Command | Prints |
| --- | --- |
| `history` | The events in order |
| `summary` | Each session with its builds, windows, outcomes, lost records, and markers |
| `markers` | The window problems that the user marked, each with its time, ID, and source |
| `status` | The running AIRI and the end of its live inspection |
| `windows` | The windows that the running AIRI has now, each with its ID, and the displays |
| `layout` | The main parts of one window of the running AIRI |
| `capture` | What it saved: a [screenshot](#screenshots-for-programs) of one window that the user approved |
| `version` | The build of the command, the recording formats it reads, and the live inspection protocol it speaks |
| `help` | The options and the window roles |

```sh
airi-diagnostics summary
airi-diagnostics history --since 2026-12-28T09:00:00Z --until 2026-12-28T10:00:00Z --role floating-chat
airi-diagnostics markers
airi-diagnostics history --marker 0123456789abcdef-21 --minutes 10
airi-diagnostics history --recording ./copied-history --session 0123456789abcdef --json
```

- `--profile <folder>` reads the history of that profile. Without it, the command uses `APP_USER_DATA_PATH`, then the profile of the installed app: `ai.moeru.airi` in `$XDG_CONFIG_HOME` or `~/.config` on Linux, and in `~/Library/Application Support` on macOS. A name that starts with a dash needs `--profile=<folder>`. The command leaves out segments of a profile that are 14 days old.
- `--recording <folder>` reads copied segments of any age. It changes only which data is read.
- `--since` is inclusive and `--until` is exclusive. An event with a duration counts when any part of it is in the range. The header of a segment comes along with its first matching event, because it names the build.
- `--marker <id>` selects 5 minutes before and after a marker, or as many as `--minutes` says, in every session. It takes the place of `--since` and `--until`.
- `--role` keeps events that concern no single window, such as gaps and display changes.
- `--json` prints one JSON document with `entries`, `sessions`, or `markers`, `notices`, `errors`, and `omitted`. Without it, notices and errors go to stderr. For every command except `version` and `help`, stderr also names the release and version of the command, and whether it came from the installed AIRI or a downloaded update.
- `history` and `markers` print everything that matches. The command lists the first 1,024 notices or errors of each code, and counts the rest by code in `omitted` or in a last line for that code.
- `summary` lists the first 1,024 runs, windows, and markers of a session. The `omitted` member of the session counts the other runs and markers, and the records of windows that are not listed. The numbers of segments, records, outcomes, and lost records are always complete.
- Every JSON document has a `selection`: the release and version of the AIRI bundle that the command came from, `fromInstaller`, the updates that AIRI would not run in `rejected`, and `uncertain` when AIRI may still be running one of them. It describes the files on disk. Only the running app knows what it runs. A `version` that could hold a branch name is `unavailable`, by the same [rules as in a recording](../../docs/ai/context/window-history-format.md#build-versions). `selection` is `null` when the wrapper refuses to start the command. The document then has `command: null`, exit code 3, and a code from `src/diagnostics-wrapper/refusal.ts` in `errors`.
- The command opens files for reading only, except for the new file of an approved screenshot. It can read while AIRI writes, and it follows the segments that AIRI starts in the meantime. Its output names neither the folder nor the arguments.

A notice, such as a missing segment, an interrupted segment, an incomplete last line, a segment without its baseline, or an expired segment, limits the evidence and keeps exit code 0. Errors set the exit code. With several errors, the highest code wins.

| Exit code | Meaning |
| --- | --- |
| 0 | The selected history was read, or AIRI answered |
| 1 | Unexpected failure, or the output cannot be written |
| 2 | Refused arguments, or an `--output` file that already exists |
| 3 | No history, no such session or marker, an unreadable file, no answer from the running AIRI, a screenshot that was not approved or not saved, or no verified command |
| 4 | Malformed records. The valid ones are still printed. |
| 5 | A recording format or a live inspection protocol that is not supported. The error names the found and the supported versions. |

### Live commands

`status`, `windows`, `layout`, and `capture` ask the running AIRI what it shows now. Start a live inspection in AIRI first. It works while window history is off, also over SSH: run the command on the machine of AIRI, as the same user.

```sh
airi-diagnostics status
airi-diagnostics windows
airi-diagnostics layout --window 3
airi-diagnostics capture --window 3 --output ./settings.png
airi-diagnostics windows --profile ./other-profile --json
```

- `--profile` selects the AIRI to ask, by the same rules as for history. The options that select history are refused.
- The command finds the credential in the profile, and never prints it or takes it as an argument. It cannot start, renew, or stop a live inspection, select a window, approve an image, or change anything in AIRI. It loads no code from AIRI.
- `running` in the JSON document names the `build` that answered, its `protocol`, and the `session` with its end. That build can differ from the one in `selection`, for example after an update of the pages. A difference is no error, because only the protocol has to match. Without an answer, `running` is `null` and `errors` has the reason.
- `windows` prints `windows`, `displays`, and `externalStage`, with the fields of a [window state in a recording](../../docs/ai/context/window-history-format.md#snapshots). It reads a long list in pages. When one page fails, it lists nothing.
- `layout` needs `--window` with an ID that `windows` lists. An ID lasts until AIRI closes. The JSON document has `layout` with the `window`, its `viewport`, and its `regions`. The [protocol](../../docs/ai/context/window-inspection-protocol.md#layout) says which windows AIRI measures and what each value means.
- When AIRI answered and a window has no layout, `running` still names the build, and the text output prints it too.
- A refusal by a wrong protocol is `unsupported-protocol`. `encountered` is the refused protocol, `supported` lists those of the side that refused it, and `refusedBy` is `command` or `airi`.

| Error | Meaning |
| --- | --- |
| `no-session` | No live inspection runs in this profile. A command that starts after the end gets this too, because AIRI removes what it left in the profile. |
| `session-expired` | Its time is over. During a read, this means that the connection ended after the last end that AIRI confirmed, and that the profile names no later one. It does not say that the time was the cause. |
| `unsafe-discovery` | What leads to the session is damaged, of another profile, or open to other users, so the command does not know whom it would ask |
| `unauthorized` | AIRI refused the credential, or another session answered |
| `connection-lost` | AIRI ended the connection before the time was over, because the live inspection was stopped or four other programs are connected |
| `timeout` | No answer in 3 seconds to the credential, in 5 seconds to a request, or in 90 seconds to a request for a screenshot |
| `window-not-found`, `window-closed` | AIRI has no window with this ID, or not any more |
| `window-changed` | The page navigated, reloaded, or crashed during the read. Run the command again. For a screenshot, the user first selects the window again. |
| `layout-unavailable` | AIRI does not measure the page in this window, or the page has not loaded |
| `layout-busy` | AIRI measures the window for another program |
| `layout-timeout` | The page did not answer AIRI in one second |

#### Screenshots for programs

`capture` saves one screenshot of the page in one window. The user decides twice: in Settings > System > Developers, they select the window under **Screenshots**, and in the review that AIRI then opens, they approve or reject the exact image. The selection lasts until the window closes, reloads, or shows another page. Each image needs its own approval.

- `--window` takes an ID that `windows` lists, and `--output` a new file. The command refuses a file or a link that already exists before it asks the user, and never replaces a file. A relative path starts at the current folder. The command follows the links in the path before the review, so a link that changes later does not move the file.
- The command waits for the user, who has 60 seconds. When it ends early, for example by Ctrl+C, the review closes.
- It writes only after it has the whole image, so a failed transfer leaves nothing. It writes to a hidden file in the folder of `--output`, and gives that file its name when it is whole. Only the user can read it. When the write fails or Ctrl+C stops it, the command removes the hidden file.
- A command that is killed during the write, or a crash of the computer, can leave a hidden `.airi-window-report-….tmp` file in that folder. It can hold a part of the image or all of it, and nothing removes it later. When the command itself cannot remove the hidden file, it says so in the notice `hidden-file-left`. `saved` in the notice says whether the image also has its own file. The notice does not change the exit code.
- The folder needs a drive with hard links, which FAT and exFAT do not have. There the command ends with `output-not-writable` after the review, and saves nothing.
- Before it writes, the command checks that other users cannot read the empty hidden file. They can when the drive ignores file modes. On macOS, they also can when the folder passes on an ACL that lets them, or when the volume ignores ownership, which is common for external disks. When the check fails, the command ends with `output-not-private` after the review, and saves nothing.
- On macOS, the command saves only on a local APFS volume that keeps ownership. It refuses network shares, such as SMB, and disks with another format, such as Mac OS Extended, even when they would keep the file private. It relies on what `ls`, `df`, and `mount` print.
- On macOS, the command also refuses a hidden file that has an ACL or extended attributes, which `ls` marks with `+` or `@`. `ls` can leave out ACL entries, and `@` hides that there is an ACL. So the command refuses harmless extended attributes, including ones that macOS added, and an ACL that only denies something.
- The JSON document has `capture` with the `window`, the `width` and `height` in pixels, and the size in `bytes`, or `null` without an image. No output has the path.
- AIRI keeps no copy. The saved file belongs to the user, and neither the retention of the window history nor "Delete all data" removes it.
- `capture` in `running` says whether that AIRI has screenshots. When it is `false`, the command does not ask for one. The other live commands still work.

| Error | Meaning |
| --- | --- |
| `output-exists`, `output-not-writable` | `--output` is no new file, or the command could not save the image there, for example on a drive without hard links |
| `output-not-private` | Other users could read a file in the folder of `--output`, or the command could not find out |
| `capture-unsupported` | The running AIRI has no screenshots for programs |
| `capture-not-selected` | The user did not select the window, or removed it |
| `capture-unavailable` | The window is hidden, minimized, or never captured |
| `capture-busy` | Another request of this live inspection is not over |
| `capture-rejected`, `capture-timeout` | The user rejected the image or closed the review, or did not answer in time |
| `capture-too-large`, `capture-failed` | The image is over 16 MiB, or AIRI could not take or show it |
| `capture-ended`, `capture-out-of-order` | The transfer of an approved image stopped. Settings > System > Developers also says so. |
| `invalid-reply`, `invalid-request`, `busy`, `answer-failed` | A fault on one of the two sides |

## Foreground window sensor

Situational presence runs in the Electron desktop app on Windows, macOS, and the Linux desktop-bridge backends whose foreground signal is live. The character reaches out a few times a day for her own reasons, with long quiet stretches between messages. She stays quiet during calls, games, presentations, and full-screen apps. Eligible long sessions, returns, and notifications can also prompt a turn; app switches alone cannot.

- The main process service `createForegroundWindowService` answers the Eventa invoke `electron.foregroundWindow.sample`. On Windows it reads the foreground window and maps the shell notification state to the sample's host-neutral `busy` field. On macOS it reads the front app from `NSWorkspace`, checks CoreGraphics window geometry for full-screen coverage, and reads the focused window title through the Accessibility API.
- On Linux it reads the active window that the desktop bridge (`src/main/services/linux-desktop/`) last pushed: the caption, the pid, and the executable from `/proc/<pid>/exe`, falling back to the window's resource class when that link is unreadable. It never reads `/proc/<pid>/cmdline` or `environ`. A full-screen window reports `fullscreen`, then the session's busy hint reports `busy` or `quiet`, and anything else reports `accepts`. The KWin backend samples today; X11 EWMH, sway, and Hyprland sample once their backends register. GNOME and unrecognized desktops have no sampler. The signal stays unavailable (`linux-foreground-verifying`) until an AIRI window's focus event is matched by an AIRI pid in the bridge's active-window report within 1 s, and three consecutive unmatched focus events revoke it again.
- On macOS, window-title reading requires the launching app to have Accessibility permission. The sampler checks `AXIsProcessTrusted` and never requests permission. Without trust, the app name and category still reach the model, but the title is empty. A user who already granted Accessibility to the launching app for push-to-talk can also use that permission for window-title reading. No new consent screen appears.
- Full-screen detection on macOS uses window geometry. On a notched display, native full screen may stop below the camera band, so the geometry check can miss it and the sample may report `accepts`. This limitation applies regardless of Accessibility trust; no Accessibility-based full-screen fallback is implemented.
- macOS does not provide this app with Focus or Do Not Disturb status, so the sensor does not detect either. It does not infer call or microphone activity from microphone use.
- koffi loads lazily on the first sample and is imported only under `src/main`. `electron.vite.config.ts` externalizes it, and electron-builder unpacks its `.node` binary from ASAR.
- The sample marks AIRI's own windows with `ownProcess: true` by process id, including the Godot stage sidecar. Focusing the sidecar was not exercised live on macOS. The service never logs titles.
- On hosts without a sampler, while the Linux signal is unverified, or when koffi fails to load, the invoke returns `null`. The situation then has no foreground app, and the gate holds with `stale-signal`.
- The renderer producer `useForegroundWindowProducerStore` polls once per second, also while the stage is hidden or minimized. `useStageHostWiring` (`src/renderer/composables/use-stage-host-wiring.ts`) runs it only in the window that hosts the character (`pages/index.vue` or `pages/stage.vue`), and only while **Share the foreground app** is on. Turning that setting off stops the poll and clears the last sample.
- `App.vue` declares the `unprompted` host capability and reports stage visibility to the situation store.
- macOS sampling was tested on one arm64 Mac without a notch. A frozen front app costs about a quarter-second main-thread stall every 10 seconds. Memory stayed under 20 MiB in a 33-minute run at 1 Hz, but accelerated cold runs exceeded that per batch and no multi-hour run was done. [macOS foreground sensor](../../docs/ai/adr/2026-10-25-macos-foreground-sensor.md) records the measurements and untested cases.

The chat model, which can be a cloud provider, learns the name, category, and window title of the app in front. Turn off **Share window titles** in **Settings > Presence** to keep titles back; while it is off, the main process answers every read with an empty title, so no title reaches a renderer. Add sensitive apps to **Blocked apps** in **Settings > Presence**. Each read carries that list to the main process, which answers `null` for a blocked app, so its name, category, and title reach no renderer, prompt, or log. An entry is an app-name glob that matches the executable or bundle name with or without `.exe` or `.app`. On Linux it also matches the window class and the desktop file name, because several apps there run under one shared `electron` or `python` executable. A window that reports no desktop file name, such as an XWayland window, takes the desktop file ids of the installed apps whose entries declare its class (`StartupWMClass`). The defaults list password managers and keyrings per platform.
The main process also answers `null` for a private browser window that says so in its title: Firefox and its forks (`Private Browsing`), Edge (`[InPrivate]`), and a Chromium title that ends with `(Incognito)`. The markers are the English ones. A browser with another interface language, or one that puts no marker in the title, is not recognized; add it to **Blocked apps**. The markers sit at the end of a title, so a title as long as the host reads (1024 UTF-16 units on Windows and macOS, 4096 from the KWin bridge) may have lost its marker, and the main process hides that window too.
While a blocked app or a private window is in front, the last allowed reading ages out, the gate holds with `stale-signal`, and the character stays quiet on her own. The situation keeps the previous app as the current one until another allowed app comes to the front. Changing the list makes the situation forget the foreground app and read it again.
**Settings > Presence** offers the installed apps to block, so nobody has to know an app's file name: the main process lists the Linux launcher's desktop files (the desktop file id is the entry) and the macOS `.app` bundles; Windows lists none yet. A custom pattern stays available for anything else.
The same page and the tray's **Hide from AIRI** menu hide something for now: one window until its app quits, the whole app for an hour or until AIRI restarts, or everything for an hour. They act on the last app in front other than AIRI. These hides live in main-process memory (`presence-hides.ts`), so all of them end when AIRI quits. The main process checks them next to the block list, and a window hide matches the host's window id (the KWin window id, the macOS window number; Windows reports none). A hide change makes every window drop its reading and the situation forget the foreground app, as a block-list change does.
To send no app at all, turn off **Share the foreground app** in **Settings > Presence**. The character then stops speaking up on her own, because the gate holds with `stale-signal`. She still answers when you talk to her.
The AIRI web extension sends page and video titles, links, and subtitles on its own. That switch does not cover it. To keep them from the model, turn off **Share browser activity** in **Settings > Presence**.
Use this sensor for awareness of the user's foreground app. Do not use it to capture screen content, and do not call koffi from the renderer.

## Window-rect sensor spike

The spike's code was removed and can be restored from Git history. Its 2026-11-04 results are in [`src/main/services/electron/window-rects-spike.md`](src/main/services/electron/window-rects-spike.md).

## Host approval

The Desktop Host uses `ask`, `auto`, or `full` on each lane.
Ask confirms every action, except a narrow read-only command without path arguments, which runs without a dialog.
Each action in Ask shows an approval card under its tool call in the reply.
When that place is out of view, for example after the reader scrolled away, the card shows above the composer.
When no chat window has focus, a system notification opens the chat at that card.
Main sends each action to each chat window, and takes the decision only over IPC from a chat window.
The card stays out of the shared approval channel of the windows, because any page of the app origin can use it.
Auto stands in for the user until the grant expires, then the lane returns to Ask.
Full grants session-scoped execution for that lane.
A turn that a recipe card started uses Ask, unless the owner let the cards of that recipe keep the mode of the session on that lane.
The owner sets this on the edit page of the recipe, for each lane.
A card starts a turn with a report, or with a message that it sends when the owner presses it.
The work that such a turn starts asks too: a background task and the turn of its result, the turn of a terminal result, a retry, and a rerun of one of its tools.
For a terminal result, Main names the card from the request that started the command, so the result asks also after its message is gone.
A rerun reads the card from the reply that holds the call, so it asks also after the message that started the turn is gone. The reply is stored with the mark that its turn got while it ran.
An approved change of the code of the recipe turns that off.
That choice covers only the work of its own recipe.
When a turn that a card of one recipe started shows a card of another recipe or sends it an event, that card gets a mark (`mixed`).
A background task of another recipe that such a turn starts gets the mark too, and so does its result. The result also gets the mark when the task itself read marked work.
Once such a turn reads the steps or the code of another recipe, or uses one of its tools, all that the turn shows or starts after that gets the mark.
The turns that a marked card starts, and the work that they start, use Ask on every lane, whatever the owner chose for either recipe.
The mark is stored with the card, and nothing clears it.
A marked card that writes the storage of its recipe marks the storage too, and each card that gets an event while the storage has the mark gets the mark.
A turn that an unmarked card started, while the owner lets the cards of its recipe keep the mode, uses no other recipe: not its steps, its code, its code word, its cards, or its tools.
In that turn the tools of the recipe cannot read marked storage, and a card that the mark reached takes the event but keeps its answer hidden.
The code of a recipe can keep a value between two calls, so marked work runs in a separate load of that code.
Later writes keep the mark of the storage. It goes when the owner clears the stored data on the edit page of the recipe, removes the recipe, or deletes all data.
Full and Auto stand for the owner. A card can report on a timer, and its code writes the text of both.
The Auto review does not count a message that a card sent as text of the owner.
Before Auto or Full applies, the chat menu shows a note of what the mode allows.
The note carries a token. The grant with that token keeps the workspace or the app that the note names.
With Remember on, the menu skips the note of that mode on this device. Settings > MCP shows the notes again.
Terminal and Computer Use are separate lanes.
These three modes do not change the MCP service settings `actions`, `all`, and `never`.
Those settings are in `services/computer-use-mcp/README.md`.

Chat request correlation identifies the application request.
It is not permission.
Electron reads the source window from the IPC sender, not from the model payload.
The Host copies the arguments when it creates a pending action.
It consumes that approval once, before execution.
Cancellation invalidates waiting approvals for the same source, session, and turn.
A committed operation keeps its actual result.
Cancellation does not report that the operation never ran.

For `computer_act`, Stage matches the Host receipt to the completed reply.
Main checks the execution IDs and sends the receipt to other open chat windows over Eventa.
Stage waits for Main to confirm the same delivery before it shows the receipt.
A chat window retains the receipt across synchronized copies of the same reply.
A change to the reply, the next request in that session, or a Stage reload revokes it.
The transcript retains the tool result. A reopened reply asks the owner to check the app before another action.
Delivery alone cannot confirm the task result. Desktop tools need a new call because a rerun replaces the original evidence.
Chat also blocks a turn retry if it would discard a `computer_act` call, even when the stream ended before a result arrived.
Check the app before sending a new request.

A new MCP config leaves the bundled Terminal off.
`terminalEnabled: true` starts it with the packaged Electron executable.
`APP_USER_DATA_PATH` selects the profile directory before the instance lock.

On Linux with a nonblank `WAYLAND_DISPLAY`, the bundled MCP server uses AUV Wayland automatically.
Chat can use `computer_observe` to get a full-display screenshot.
`computer_verify` with `screenshot_ready` requests a screenshot and returns PNG metadata. AUV can reuse a frame.
The portal can prompt for screen sharing. The Host allows 130 seconds for an observation or PNG verification response.
Terminal and PTY access do not depend on AUV startup or capture.
The Wayland backend does not send desktop input.

## Computer use

The desktop chat composer starts with **Use computer** on. Turn it off to send a request without desktop access.
The selection is local to the composer. A new composer starts with it on. While a request runs, its selection is locked.
Turn it off before sending messages that must not receive computer-use tools.

Only the current selection grants access, including retries and tool reruns. Historical messages do not grant access.
The selected request receives `computer_use` and `computer_use_read_image`.
The first tool accepts AUV arguments for command help.
Use `["invoke", "--help"]` and command-specific help to discover supported operations.
Native observation, screenshot reads, and history previews are currently denied without trusted observation scope and capture provenance.
Trusted window capture requires lifecycle binding at dispatch. Window titles and model-supplied targets do not grant access.
This containment does not establish admission for visual tasks. See `docs/ai/adr/2026-11-09-native-observation-admission.md`.

Electron starts a private AUV daemon with the matching AUV SDK and CLI 0.0.43 on demand, over a private Unix socket or Windows named pipe.
Each CLI call runs its command on that daemon. The CLI and the daemon both write their traces and artifacts to the same store.
It serializes commands across windows, stores artifacts under the app's user-data directory, and stops the daemon during app shutdown.
The CLI runs without a shell. Model arguments cannot change the device, endpoint, run, or storage root.
Nonzero exits retain AUV output and failure details as tool errors. A zero exit code does not prove that the intended UI change occurred.

On macOS, grant Accessibility and Screen Recording permissions to AIRI when the OS requests them.
The packaged app is its own TCC responsible process, also when a terminal or Steam starts it.
A development run uses the permissions of the terminal that starts it.
Some application actions also need Automation permission. Available commands depend on the OS and AUV backend.
Use this feature for local native applications. It does not expose a remote-device gateway or replace the separate `services/computer-use-mcp` service.

The desktop package includes the platform CLI as an optional dependency and unpacks its executable from ASAR.
Do not omit optional dependencies when building an installer. Linux musl does not have a matching CLI in this version.

## Packaging

The installer bundles the Godot stage sidecar from `engines/stage-tamagotchi-godot/out/<win|mac|linux>` as `resources/godot-stage`. Exporting it needs the Godot editor version that the root `global.json` pins as `Godot.NET.Sdk`, with export templates, and the .NET 10 SDK (see the engine README, "Exporting").

`electron-builder.config.ts` checks that output in `beforePack`. By default a missing or empty directory logs a warning and the package is built without the sidecar, so the Godot renderer cannot start. Set `AIRI_REQUIRE_GODOT_STAGE=true` to fail packaging instead; `pnpm release` does.

The same hook reads the built launcher, `out/launcher/index.mjs`, and stops packaging when its feed host or one of its trusted keys is a known upstream one, also when updates are off (`scripts/check-launcher.ts`). It also stops when it cannot read the update config with certainty. It knows only the identities in this repository's history, so it does not catch a new upstream key or a mirror of upstream's feed.

Build fork releases with `pnpm release <version>` from the repository root. It exports the sidecar, packages the installers, and uploads them to a draft GitHub release. See [`pnpm release`](../../scripts/dev-tools/README.md#pnpm-release). Releases use the fork's repository, `releaseRepository` in `src/shared/release-repository.ts`. Releases set no update feed, so their updater is off and the About page links to the fork's releases. A build updates itself only when it sets both `AIRI_UPDATE_FEED_URL` and `AIRI_UPDATE_PUBLIC_KEY`, and never on macOS, where builds are ad-hoc signed. [`pnpm publish-update`](../../scripts/dev-tools/README.md#pnpm-publish-update) fills such a feed.

A fork build sends no error reports to upstream. Error reports are off unless the build sets its own `AIRI_ERROR_REPORT_DSN` and `VITE_ENABLE_ANALYTICS`, and the user turns the analytics setting on. Source maps are made and uploaded only when the build also sets `AIRI_SENTRY_ORG`, `AIRI_SENTRY_PROJECT`, and `SENTRY_AUTH_TOKEN`. See `src/shared/error-report-source.ts`.

Windows is planned, not checked: no Windows installer is built or tested (see [Platform support](../../README.md#platform-support)). The `build:win` script and the `win` and `nsis` sections of `electron-builder.config.ts` stay in place.

### Diagnostic command wrapper

`buildDiagnosticsWrapper` in `scripts/build-diagnostics-wrapper.ts` writes `out/diagnostics/index.mjs`, which starts the [diagnostic command](#window-history-command) of the bundle that AIRI uses in a profile. The `beforePack` hook of `electron-builder.config.ts` calls it, so every installer has the wrapper. It takes the trusted keys and the other update settings from the built launcher, after the check of its feed host and keys.

Only an installer replaces the wrapper. The command, `main/diagnostics.mjs`, ships in the bundle and can come with a bundle update. It exports `run`, as `src/shared/diagnostics-command.ts` describes, and may import only Node.js built-ins and `.mjs` files that its own bundle lists. `scripts/diagnostics-imports.ts` stops the app build on any other import.

- The shell command, `build/airi-diagnostics`, is in the resources folder of the Linux and macOS apps. It starts the wrapper with the AIRI executable and `ELECTRON_RUN_AS_NODE=1`. It passes on only the variables that select the profile and tell who updates the app, because Node.js and Electron apply others, such as `NODE_OPTIONS`, before the wrapper runs.
- The deb and rpm packages also install `build/linux/airi-diagnostics` as `/usr/bin/airi-diagnostics`, which starts the one in `/opt/AIRI/resources`.
- The profile also selects the bundle. No other argument affects which command runs.
- With updates off, the command comes from the installer, and the update state is not read. Otherwise the updater's own client chooses the bundle and checks its signature, without updates that wait for the next start. The wrapper also rejects an update whose signed manifest names another release. The wrapper writes nothing and opens no connection.
- The wrapper compares every main-process file of the chosen bundle with its listed hash, then runs those same bytes. It refuses a file that a link places outside the bundle. The installer's file list has no signature, so this check finds damage there, and does not stop someone who can write to the installation.
- Without `--json`, standard error names each update that the updater would not run, with a fixed reason. It also says when AIRI may still be running such an update, during the last launch that an unconfirmed update gets.
- A refusal exits with code 3 and prints `airi-diagnostics: <code>: <message>` to standard error, or the code in a JSON document with `--json`. `src/diagnostics-wrapper/refusal.ts` lists the codes. Every other exit code comes from the command.

## Fullscreen workspace

The fullscreen workspace is an experiment, and it is off by default. It shows settings and the chat beside the character, in a workspace that covers the work area.
Turn on **Fullscreen workspace** in the experimental features of the system settings. Then choose a window mode:

- **Single window**: the main window grows over the work area and becomes the workspace.
- **Separate window**: a window of its own shows the workspace with its own view of the character. The main window stays on the desktop, above that window.

The two modes differ only in the window that hosts the workspace. Both use the same parts in `src/renderer`:

- `components/fullscreen/surfaces.ts` is the registry of the surfaces, such as settings and the chat.
- `stores/fullscreen.ts` holds the phase of the mode, the surface that shows, and the surfaces that stay mounted.
- `composables/use-fullscreen-layout.ts` holds the surface width, its drag, and the place of the character.
- `components/fullscreen/fullscreen-overlay.vue` shows the island and the surface. `fullscreen-backdrop.vue` shows the backdrop.

Each host adds only what its window needs:

- `pages/index.vue` is the page of the main window. It runs the open and close transitions, because the main window moves and grows.
- `pages/workspace.vue` is the page of the separate window. The window covers the work area from the start.
- In `src/main`, `windows/main` and `windows/workspace` answer the same fullscreen events for their windows.
- `src/main/index.ts` opens settings and the fullscreen chat where the mode says.

To add a surface, add an entry to `fullscreenSurfaces`, and add its id to `FullscreenSurfaceId` in `src/shared/eventa`.
The island then shows its button, and its panel stays mounted until the mode closes. The routes under its `prefixes` sit under the page of each host.

When the user changes the window mode, `moveFullscreen` in `src/main/windows/shared/fullscreen.ts` moves the workspace.
It packs the surfaces of the old window, closes that window through its pages, and opens the pack in the new window.
A page with unsaved changes can stop the move. A panel that holds state calls `useFullscreenCarry(surface, { collect, restore })`.
The chat carries its unsent draft this way, and settings carry the page that shows.

The view of the character in the separate window is a second render. It only renders the model, so the main window stays the one host of voice.
It does not follow speech or expressions.

## Dependencies

The main process bundles every package in `devDependencies`. The renderer bundles all packages.
electron-builder copies only `dependencies` and `optionalDependencies` into `app.asar`.

- Add a pure JS package to `devDependencies`, also when the main process imports it at runtime.
- Add a package to `dependencies` only when it loads a `.node` file or another binary file at runtime.

A package in `dependencies` stays external in the main bundle. electron-builder then copies it and its dependency tree into `app.asar`.

## Verification

Run the focused runtime tests:

```sh
pnpm -F @proj-airi/stage-tamagotchi exec vitest run src/main/services/airi/computer-use/runtime.test.ts
```

Run the tests of the fullscreen workspace:

```sh
pnpm -F @proj-airi/stage-tamagotchi exec vitest run src/renderer/stores/fullscreen.test.ts src/renderer/window-context.test.ts src/main/windows/chat/mode-switch.test.ts src/main/windows/shared/fullscreen.test.ts
```

Set `AIRI_COMPUTER_USE_LIVE=1` to include the bundled CLI/private-daemon test.
It invokes help and an invalid argument, without injecting desktop input.
For renderer verification, launch with `APP_REMOTE_DEBUG=true` and an unused `APP_REMOTE_DEBUG_PORT`, then attach `agent-browser` to the chat CDP target.

## Local WebStorm reference check

The local command asks WebStorm for a declaration at one saved JavaScript or
TypeScript position. It uses the desktop MCP client and does not register a
Chat tool. It does not change the AIRI or WebStorm configuration.

Use a trusted WebStorm MCP server on the same machine. Supply its port, the
canonical ASCII project path, and a source directory relative to that project.
Use forward slashes for relative paths. Do not run this command through a
client that forwards private paths or results.

Give the saved reference file's SHA-256, not the target file's hash. Use
zero-based UTF-16 line and character offsets. The result ranges are half-open.

```sh
pnpm -F @proj-airi/stage-tamagotchi exec tsx scripts/inspect-ide-reference.ts \
  --project /home/user/demo --scope src --port 64321 --file app.ts \
  --line 4 --character 6 --revision <saved-reference-sha256>
```

The command contacts only the loopback IDE endpoint and calls only its
read-only symbol lookup. It returns relative paths, saved byte hashes, and
name ranges. It does not return Quick Documentation or source text.

A resolved result contains one usable WebStorm candidate. Saved byte hashes
do not identify the WebStorm index or its unsaved buffers. A partial result
can contain no candidate. It does not prove that the definition is absent.
Aliases are not forced to match the target's name. The adapter does not
guess a target when WebStorm reports only an unsupported declaration or
an index error.

When WebStorm returns a saved, single-line named import alias, the command
can ask about the imported name once. Both lookups share one time limit.
It does not follow default, namespace, multiline, or ambiguous imports.

## Local TypeScript reference check

Use this separate command for a saved JavaScript or TypeScript snapshot. It
runs the installed TypeScript language service in memory. It does not start
WebStorm, add a Chat tool, or fall back to another provider.

The `@proj-airi/saved-source-navigation` resolver receives only the selected snapshots.
The command checks the file list and saved revisions.

Supply the saved reference file's SHA-256, zero-based UTF-16 position, and
each other file the service can read. With the workspace tools installed,
run this command from the desktop app directory:

```sh
node --import tsx scripts/inspect-typescript-reference.ts \
  --project /home/user/demo --scope src --file app.ts \
  --line 4 --character 6 --revision <saved-reference-sha256> \
  --include lib/index.ts --include lib/definition.ts --alias '@app/*=lib/*'
```

The source and includes are relative to the source directory. The limit is
64 files, 1 MiB per file, and 4 MiB for the snapshot. The service resolves
relative specifiers, explicit alias mappings, and ambient modules declared in
the listed files. An alias has an exact key and target, or one trailing wildcard
on each side. The service does not load
project configs, plugins, packages, or source outside the selected files.

The index revision identifies the captured bytes and compiler settings.
It does not identify an editor buffer or a complete project. An unresolved
import or triple-slash path or type reference keeps a single candidate partial.
Multiple locations stay ambiguous. A module path can point to the start of a
file with a zero-length range. If the list includes the module, a namespace
reference can point to the import in code or JSDoc.

For a list you use again, put a JSON file in the source directory. Give sorted
relative paths, including the reference file. Use sorted explicit aliases if
needed. A preview does not grant access or open source files.

~~~json
{
  "files": ["app.ts", "lib/definition.ts", "lib/index.ts"],
  "aliases": ["@app/*=lib/*"]
}
~~~

~~~sh
node --import tsx scripts/inspect-typescript-reference-list.ts preview \
  --project /home/user/demo --scope src --manifest reference-list.json
~~~

To run a lookup, replace `preview` with `lookup` and add
`--file`, `--line`, `--character`, and `--revision`. In a local terminal,
review the displayed list and type the confirmation for that run. This is a
local confirmation, not proof of identity. A changed list, directory, or
listed file invalidates it. No approval is saved.

### Local reference regression checks

With the workspace tools already installed, run the focused checks from the
desktop app directory:

```sh
node --import tsx scripts/check-local-reference.ts --scratch /absolute/test-storage
```

Choose an existing directory with an ASCII path on a drive you allow the test to write. The
command makes and cleans its own temporary subdirectory. It has no default
scratch directory, does not start an IDE, and does not run the browser test
configuration. Run it explicitly. The default Vitest and CI suites do not
include it.

The checks use the real TypeScript service on synthetic files. They exercise
the local manifest lifecycle in process. That is separate from testing
confirmation input through a terminal.
