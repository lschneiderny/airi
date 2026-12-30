# Window history format

Window history is an optional record of what happened to AIRI's own windows. This page defines recording format 1 for people and tools that read the files. The [window diagnostics ADR](../adr/2026-12-28-window-diagnostics.md) explains why it holds no private content. The [desktop README](../../../apps/stage-tamagotchi/README.md#window-history-command) describes the command that reads it.

The schemas in `apps/stage-tamagotchi/src/shared/window-history/recording.ts` are the exact contract. The app encodes each record through `encodeWindowHistoryRecord`, and every reader parses through `parseWindowHistoryRecord`. `WindowHistoryStorage` in `apps/stage-tamagotchi/src/main/services/airi/window-history/storage.ts` writes the segments, and `WindowHistoryRecorder` in `recorder.ts` beside it feeds them. `WindowHistoryService` in `index.ts` starts it before the first window when the user turned recording on. The choice is in `window-history-options.json` in the profile, and a missing or invalid file means off. An invalid file stays until the next choice replaces it.

## Versions

Format 1 is frozen once it is on `main`. A change to a vocabulary, a shape, or a meaning needs a new format number and a decision about which versions a reader supports. Existing files are never rewritten.

The first line of a segment in every version is a JSON object with `"format":"airi-window-history"` and a positive integer `version`. A reader checks these two fields before anything else. An unknown version is an unsupported format. Any fault within version 1 is a malformed record.

The format version is independent of the app version and of the live inspection protocol.

## Files

The app keeps segments in the `window-history` folder of its profile:

| Name | State |
| --- | --- |
| `<session>-<segment>.active.jsonl` | The recorder appends to it. The last line can be incomplete. |
| `<session>-<segment>.jsonl` | Completed. It ends with a whole line and never changes again, so a tool can archive it. |
| `<session>-<segment>.interrupted.jsonl` | Recovered after a crash or a failed write. The last line can be incomplete, and later records can be missing although every line is whole. A reader reports each one. |

- `<session>` is 16 random lowercase hexadecimal characters, new for each app session.
- `<segment>` has six digits. It counts from 1 in each session and never restarts, also after a clear. A missing number means that a segment was cleared, expired, or not copied.
- A recorder never appends after an incomplete line. It starts a new segment with `storage-recovered`. A segment whose first write fails is removed.
- When the app starts, it renames the `.active.jsonl` files of earlier sessions to `.interrupted.jsonl` and keeps their content.
- A segment ends before an append would take it past 4 MiB, on a new UTC day, and when the running bundle changes.
- Only the user can read the folder and its files. The recorder refuses a folder that is a link.
- If something else replaces the folder or the open segment while AIRI records, the recorder closes its file, refuses that operation, and changes nothing at that place. A real folder is the recorder's own from the next operation on, with the limits below, so keep copies somewhere else. The recorder checks right before each change to a file and cannot notice a replacement in between.
- If the open segment is moved away or deleted, the recorder goes on in a new one with `storage-recovered`.
- If the length of the open segment changes in place, for example because an earlier copy is written over it, the recorder leaves it as `.interrupted.jsonl` and goes on in a new one with `storage-recovered`. It cannot notice a change that keeps the length.
- Each segment is UTF-8 JSON Lines. A line has at most 1 MiB.

```text
segment 1                     segment 2                     marker, recording off
┌──────────────────────┐      ┌──────────────────────┐      ┌──────────────────────┐
│ header   build, host │      │ header   build, host │      │ header   "marker"    │
│ baseline all windows │ ───► │ baseline all windows │      │ marker   all windows │
│ events ...           │ size │ events ...           │      └──────────────────────┘
└──────────────────────┘ day  └──────────────────────┘
```

A segment starts with its header. A `baseline` follows, so each file explains windows that never move. When `startedBy` is `marker`, one `marker` record follows instead, its snapshot is the baseline, and nothing comes after it. A reader reports any other record there and does not use it.

The recorder keeps at most 14 days and 256 MiB of segments, counting the open one. It deletes whole segments only:

- A segment expires when its header is 14 days old, also while recording is off. The recorder checks this at app start, before each write, and when the next segment is due. Without a readable header of this format, the age of the file counts.
- If the open segment expires, a new one starts with `new-day`. Its baseline has the time of the oldest record that waits, or the current time when none does. A record that is itself 14 days old is not stored.
- If a write would pass 256 MiB, the segments with the oldest headers go first. If the open one is the oldest, because the clock moved back, it ends with `size-limit` and goes first too.
- A record never pushes out a segment with a later header. While such segments fill the folder, new records are lost with the reason `storage-limit` until the clock has passed the oldest of them.
- If a segment that has to go cannot be deleted, nothing is written. The lost records are reported with the reason `storage-limit`.
- A segment that someone puts back into the folder counts from the next write, also while AIRI records. It can be deleted at once.
- Files with other names, and copies outside the folder, are never counted or deleted.

The header holds the oldest time of its segment. If the system clock moves behind that time, the recorder starts a new segment with `clock-changed`. Readers never apply the age limit to a copy.

## Every record

| Field | Meaning |
| --- | --- |
| `type` | The record type. |
| `seq` | A counter for the session. It rises within a segment and also counts records that were lost. A jump can be larger than the [loss](#lost-records). |
| `at` | The UTC time as `2026-12-28T09:00:00.000Z`. For a record with `durationMs`, this is the end. |
| `elapsedMs` | Whole milliseconds since the app session started, from a clock that never moves back. A record from the same millisecond as the preview of a [report](#reports), but after it, has one millisecond more. |

Every field is required, and a reader rejects a record with an unknown field or value. `"unavailable"` means that the host cannot vouch for a fact. It never means "no". Window, display, and operation numbers count from 1 and are valid only within their session.

Positions, sizes, and work areas are in device-independent pixels.

## Header

| Field | Values |
| --- | --- |
| `session`, `segment` | The same as in the file name |
| `startedBy` | `app-start`, `recording-enabled`, `size-limit`, `new-day`, `clock-changed`, `build-changed`, `history-cleared`, `storage-recovered`, `marker` |
| `build` | `version`, `releaseId`, and `commit` of the running bundle, and the `electron` version, each possibly `unavailable`. [Build versions](#build-versions) lists the forms of `version`. |
| `os` | `linux`, `macos`, `windows` |
| `displayBackend` | `macos`, `linux-wayland`, `linux-xwayland`, `linux-x11`, `windows`, `unavailable` |
| `stageMode` | `window`, `desktop` |

### Build versions

- A release: `2026.12.0`
- A numbered prerelease: `2026.12.0-beta.7`, with the channel `alpha`, `beta`, `rc`, `canary`, `nightly`, or `dev` and one number
- A published nightly: `2026.12.0-nightly.20261228.03b70720d`. The date has to match the year and month, and the last part has to be the start of `commit`, as `pnpm publish-update` cuts it.

Every other version is `unavailable`, because a version made by hand can hold a branch name. A published nightly without its `commit` is `unavailable` too. `releaseId` still names the release.

## Snapshots

`baseline` and `marker` hold the state of every window. A marker also has the `source` `tray` or `developers`.

A marker holds the windows as they were when the user marked a problem, not when it was written. The menu of the tray can have taken the focus by then. While AIRI records, the marker is one record in the open segment, and a [lost](#lost-records) one counts in the `gap`. While recording is off, it is a segment of its own, and AIRI tries to write it once. A marker that fails then leaves no segment and no `gap`, and AIRI tells the user.

A marker can have to wait for records before it, for example while the disk refuses them. If its own write has not begun 10 seconds after the press, AIRI gives the marker up and tells the user. While AIRI records, the marker is then lost with the reason of the latest failure, or with `write-failed` when the disk is only slow. A write that has begun has no such limit, because AIRI cannot call it back. Its result decides, except at a quit, which waits one second, and when the user chooses **Clear** or **Delete all data**. Both end the wait of every marker at once, and AIRI counts it as not saved. A write that has begun still goes on, and the deletion comes after it. If the deletion fails, the marker can still be in the history.

- `windows` lists each window with its `id`, `role`, the flags `visible`, `focused`, `minimized`, `maximized`, `fullscreen`, `alwaysOnTop`, and `responsive`, then `load` (`loading`, `loaded`, `failed`, `crashed`), `size`, `position`, `destination`, and the open `dialogs`.
- `displays` lists each verified display with its `id`, `bounds`, `workArea`, and `scale`. The bounds give the arrangement. The `id` is a number of this session and never names the monitor.
- `externalStage` is the state of the Godot stage: `stopped`, `starting`, `running`, `stopping`, `failed`. Its windows are not recorded.

Roles: `about`, `beat-sync`, `caption`, `capture-preview`, `chat`, `controls-menu`, `dashboard`, `desktop-overlay`, `devtools`, `editor`, `floating-chat`, `inlay`, `main`, `notice`, `onboarding`, `settings`, `spotlight`, `stage`, `widget`, `workspace`, and `unknown` for a window without a registered role. `capture-preview` is the local screenshot review. It has only [window records](#window-records), and its `destination` and `dialogs` are always `unavailable`. A reader rejects an operation or a UI record that names it.

## Window records

| Type | Fields |
| --- | --- |
| `window-created` | `window`: the full state, as in a snapshot |
| `window-changed` | `change`: `closed`, `shown`, `hidden`, `focused`, `blurred`, `minimized`, `restored`, `maximized`, `unmaximized`, `fullscreen-entered`, `fullscreen-left`, `always-on-top-enabled`, `always-on-top-disabled`, `always-on-top-unavailable`, `unresponsive`, `responsive`, `load-started` |
| `window-loaded` | `outcome`: `succeeded`, `failed`, `cancelled` |
| `window-crashed` | `reason`: `clean-exit`, `abnormal-exit`, `killed`, `crashed`, `oom`, `launch-failed`, `integrity-failure`, `memory-eviction`, `other` |
| `geometry-changed` | One drag, resize, or animation: `cause` (`drag`, `resize`, `animation`, `unattributed`), `from`, `to`, `endedBy` (`signal`, `quiet`), `outcome`, `durationMs`, `operation` |
| `displays-changed` | `displays`, as in a snapshot |
| `external-stage-changed` | `state`, as in a snapshot |

Records after `window-created` name their window by `id` and `role`.

### Movements

A `geometry-changed` sums up one movement of a window. It holds the first and the last geometry and no step in between, so it never holds the path of a pointer.

| `endedBy` | When | `outcome` |
| --- | --- | --- |
| `quiet` | Nothing moved for 250 ms. `durationMs` includes them. | `succeeded` with a trusted last `position`, otherwise `unverifiable` |
| `signal` | The owner of the movement ended it, or a movement with another cause or another gesture began. Where KWin places the windows, a signaled end also waits for 250 ms without a change, because KWin reports the last places later. | As for `quiet` |
| `signal` | The host stopped vouching for the position. The record follows at once, and another one when the position is back. | `unverifiable` |
| `signal` | The window closed, or recording stopped, during the movement. | `cancelled` |

- `succeeded` says that the host confirmed where the window is. It does not say that AIRI, or anyone, wanted it there.
- `cause` is known when AIRI moves the window itself or starts the gesture, and when Electron announces a gesture by hand, which it does on macOS and Windows. Everything else is `unattributed`, such as a move by the window manager, or a drag that goes on after the hand rested for 250 ms on Linux.
- `operation` is the [operation](#operations-and-outcomes) that was under way when the movement began, or `null`. A movement that is under way when an operation begins ends there with `signal`, and so does the movement of an operation that `succeeded`. A later change is then a movement of its own.

## Operations and outcomes

`operation-requested` and `operation-finished` share an `operation` number. The request has a `target`. The end has an `outcome`, `durationMs`, and what a trusted read `observed`. An operation has one end at most. A request without an end was still open when the segment or the session ended.

- `target` and `observed`: one `property` of `position`, `size`, `bounds`, `display`, `fullscreen`, or `always-on-top`, with its values
- `outcome`: `succeeded`, `failed`, `timed-out`, `superseded`, `cancelled`, `unverifiable`

Each action sets its own properties. The `target` is one of them, and `succeeded` needs a trusted `observed` value of one of them. Any other pair is malformed.

| `action` | Properties |
| --- | --- |
| `place`, `floating-chat-move` | `position`, `bounds` |
| `resize` | `size`, `bounds` |
| `tray-layout` | `position`, `size`, `bounds` |
| `display-hand-off` | `display` |
| `fullscreen` | `fullscreen` |
| `pin` | `always-on-top` |

AIRI records an operation where it decides about a window, not for each frame of an animation or each step of a gesture. A window that moves without an operation was moved by the user, the window manager, or a part of AIRI that only follows another window.

| `outcome` | Meaning |
| --- | --- |
| `succeeded` | The host took the request, and a trusted read shows the `target`, within the same pixel. |
| `failed` | Electron or KWin refused the request, or one step of it. The record never holds the error. |
| `timed-out` | The host vouches for the property, and it was not the `target` when the time was up. That a host accepted the request does not change this. |
| `superseded` | A newer operation on the same window decides about the property. The pin is one property, and everything else is the other. |
| `cancelled` | The window closed, recording stopped, or AIRI gave the request up. |
| `unverifiable` | The time was up, and nobody could vouch for the property, or the host never took the request, or AIRI learned only later that the window reached the `target`, or an earlier request could still move the window away from it. |

The time is 1 second from the request, with these exceptions:

- An animated `place` or `tray-layout`, and a chat that glides, have the length of the animation and 1 second.
- `display-hand-off` has 1.5 seconds, the limit of the stage itself. When it is over, the stage goes back, and that is a hand-off of its own.
- `fullscreen` starts again with each step of the page, and has the length of the step and 1 second.

`fullscreen` tells whether the main window covers the work area of a display, because the mode is AIRI's own and not the host's. After the mode, it is `false` once the window is back at its place from before it. The way out is one operation from its first step to the end of the mode. If the host refused a step, it is `failed`, also when a later step brought the window back. It is `cancelled` if the page reloads on the way and takes the mode up again. `display` is the display whose work area the stage covers, give or take one pixel, which rounding to another scale can cost.

Both compare the window only with what the host vouches for at that moment, as `displays` holds it. AIRI can ask for a place that nobody can vouch for:

- On native Wayland, where `workArea` is `unavailable`, the window has to cover the whole display, and the stage may not lack a single pixel of it. If it covers less, `observed` is `unavailable`, also when the window is where AIRI wanted it.
- While `displays` is `unavailable`, or when mirrored displays share the place of the stage, no display is named. On native Wayland, a stage that covers two displays at once names none either.
- Where a compositor places the window, `fullscreen` can turn `false` only if the place from before the mode was known and the displays were not rearranged since. AIRI keeps that place only while it records the mode, so it cannot turn `false` for a mode that began before the recording or before a clear.

`durationMs` counts from the request to its end. An answer that comes after the end is not recorded.

A gesture becomes one operation when it ends, so its steps are never recorded: a drag of the floating chat when the hand lets go, with the place where the chat comes to rest, and a resize by hand after 250 ms without a step. A step that comes later begins another resize, also when AIRI was too busy to notice the pause. If the host refused one step of a resize, the whole resize is `failed`, also when a later step worked. While KWin still has to answer a step that it got, the resize is not `succeeded`. A position that is lost during a resize ends the first part of it as an operation of its own, and a refused step of that part refuses the rest too. If the host stops vouching for the position during a drag, the `target` is where the last step before that was to bring the chat. The movement of the gesture names that operation, and `durationMs` starts at the request, not at the start of the gesture. A new drag or resize supersedes an operation on the place of the window.

On native Wayland, a window has a new size only when the compositor shows it. Until then, Electron already reports the size that AIRI asked for, so that size never ends an operation as `succeeded` or `timed-out`, and `observed` never holds it. A `size` target needs a window that proved which compositor window it is, but no known `position` or `displays`. Without that proof, the operation ends as `unverifiable`.

The compositor can also still show what AIRI asked for before. For 1 second after a request was `superseded` or `cancelled` before it showed, or a placement that KWin got was `failed`, a window that is at the `target` of the next one proves nothing yet: the earlier size or place can follow. The operation then succeeds only when the compositor shows the `target` again after that earlier request. If it never shows the change in between, the operation is `unverifiable`. The same holds for each step of a drag or an animation that KWin gets, although no step is recorded: a chat that is dragged away and back is not `succeeded` while the way out can still show. For a placement, that second starts when KWin gets it. If it had to wait until KWin answered another one, a later request can show before it. A size that AIRI asks Electron for later can also show before a placement that KWin already got, and then the placement still counts, also after KWin answers it. For the floating chat and the controls menu, AIRI asks Electron for the size of each placement when KWin gets it, and that size can show first. Such a placement counts until a trusted reading shows both its position and its size. The reading proves nothing while an earlier placement has the same size and the window can still be at a place from before it. While KWin has to answer a placement, no operation on the place of the window is `succeeded`.

A hide ends that proof, because the next show makes a new compositor window. The compositor can list the old one for a while. That confirms no operation, and an answer about it neither confirms nor refuses one. Until the window proves its new compositor window, its `position` is `unavailable`, also in snapshots. An operation can still succeed when the window proves its new compositor window in time. For a pin, KWin also has to take the request for that new window. That also holds for a pin that AIRI asked for while it had no connection to KWin. AIRI does not repeat a placement that KWin got for the old window, so that one ends as `unverifiable`.

Two pointer positions that contradict KWin end the proof of every window too, although KWin goes on with the same windows. When one of them is shown or focused next, every visible window proves itself again. An answer to what AIRI asked for before that neither confirms nor refuses an operation, as after a hide.

Without success, `observed` can be `unavailable`, and the actions of the first three rows can report any of `position`, `size`, and `bounds`.

A reader checks each record alone. It does not compare the end of an operation with its request, so `succeeded` with a value other than the `target` is still a valid record.

## UI records

Main writes these from fixed codes that a page of AIRI or main itself sends. It takes the window and the time from the message, and drops a report that is not exact, not new, or not from the main frame of a window with a known role. No record holds a route, its parameters, or a text.

| Type | Fields |
| --- | --- |
| `navigation` | `window`, `destination`, `outcome` |
| `dialog` | `window`, `dialog`, `change` (`opened`, `closed`) |
| `action` | `window` (`null` for the tray), `action` (`open-settings`, `show-floating-chat`, `apply-window-layout`), `outcome`, `durationMs`, `operation`. |

- Destinations: `stage`, `chat`, `workspace`, `settings`, `developers`, `editor`, `onboarding`, `other`
- Dialogs: `bug-report`, `unsaved-changes`, `delete-confirmation`

### Navigation

A `navigation` says that a window went to another page of the app, or tried to. Another parameter or query of the same page is none, and neither is another surface of the fullscreen mode, because it changes no route.

| `destination` | Pages |
| --- | --- |
| `stage` | The main window and the desktop stage |
| `chat` | The chat window and the floating chat |
| `workspace` | The fullscreen window |
| `settings` | Every settings page but the developer settings |
| `developers` | The developer settings and the devtools pages that they open |
| `editor`, `onboarding` | The page of that name |
| `other` | Every other page, and an address that matches none |

| `outcome` | Meaning |
| --- | --- |
| `succeeded` | The window shows the page. |
| `cancelled` | The page before it did not let go, for example because of unsaved changes. |
| `superseded` | A newer navigation took over. |
| `failed` | The page could not be loaded. The record never holds the error. |

In a snapshot, `destination` is the last page that the window reached. It is known for a window that was open before the recording began. It is `unavailable` until the page reports, and again after a crash, a failed load, or the start of another document.

### Dialogs

| `dialog` | Opens for |
| --- | --- |
| `bug-report` | The bug report form |
| `unsaved-changes` | Leaving a character card with unsaved changes |
| `delete-confirmation` | Deleting a character card or a picture of its gallery |

A record never holds what the dialog says or which button the user pressed. No other dialog is recorded, and neither is a delete button that asks for a second press. Two dialogs of one kind in a window count as one.

In a snapshot, `dialogs` lists the kinds that are open. It is known as soon as the page reported anything, and it becomes `unavailable` together with `destination`. A dialog whose page goes away gets no `closed`.

### Actions

An `action` is one record at the end of something that the user asked for. `window` is the window with the control that they pressed, and `durationMs` counts from the press.

| `action` | `succeeded` when |
| --- | --- |
| `open-settings` | The window that shows settings in the current fullscreen mode is visible, its page is `settings` or `developers`, and it is the page that the user asked for. |
| `show-floating-chat` | The floating chat is visible and unfolded, and its page is `chat`. |
| `apply-window-layout` | The main window has the size, or the size and place, that the user chose in the tray. |

| `outcome` | Meaning |
| --- | --- |
| `succeeded` | A reading of the window and its page showed the result in time. |
| `failed` | AIRI could not do its part, such as loading the window. The record never holds the error. |
| `timed-out` | The time was up, and the window showed something else, for example a page that asks about unsaved changes, or no chat because the main window covers the display. |
| `superseded` | The user asked for the same kind of thing again, or folded the chat. |
| `cancelled` | The window closed, the fullscreen mode ended, or recording stopped. |
| `unverifiable` | The time was up and the page had not reported where it is, or the result showed only after it. |

The time is 1 second after AIRI did its part, so the load of a new window does not count. The way into the fullscreen mode has the length of each step and 1 second. A load has no limit of its own, so an action can also end with a later request or with the recording. AIRI compares the page that the user asked for in memory, and no record names it. When AIRI moves settings to another window because the fullscreen mode changed, that is no action.

The chat button of the main window shows the chat or folds it, and only a press that shows it is an action. A click on a notification counts for the window that it comes from: `spotlight` for a result, `main` for an approval. The chat in its own window or in the fullscreen mode is not recorded, and neither is a chat that opens because the user chose another chat mode.

A layout is also an [operation](#operations-and-outcomes) with the action `tray-layout`, and the action follows its end with the same outcome and `durationMs` and with its number in `operation`. There is one exception: when nobody can read where the window is, AIRI asks only for the size. For a layout that has a place too, the operation can then succeed while the action is `unverifiable`. When the page of the main window is gone, AIRI does not move or resize the window. The action is then `cancelled`, and its `operation` is `null`. `operation` is also `null` for the other two actions.

## Limits of the evidence

- `gap` reports lost records: `reason` (`queue-full`, `write-failed`, `storage-limit`), the number `dropped`, and the first and last loss in `from` and `to`. [Lost records](#lost-records) says when each one is written.
- `recording-stopped` ends a recording: `reason` (`disabled`, `app-quit`). AIRI also writes `app-quit` before a restart for an update. If that update then cannot restart AIRI, the recording goes on in the next segment of the same session, with `startedBy` `app-start`. Without it, the app crashed, or the recorder could not store the end or a loss from before it.
- A reader cannot tell that segments are missing after the last one it has.
- The times show when AIRI was in use.
- `responsive` is `unavailable` until the window stops responding or responds again, and `load` can be `unavailable` until the next load. Electron reports both only as they change.
- `position`, `displays`, and `alwaysOnTop` hold only what the host can vouch for. macOS, X11, and XWayland report them. Native Wayland reports none of them by itself. There, `position` and `displays` need KWin, sway, or Hyprland and a window that proved which compositor window it is since it was last hidden. `displays` also needs monitors that differ in size or scale: nothing else tells Electron's display from the compositor's, so with two alike monitors all of `displays` is `unavailable`.
- On native Wayland, `alwaysOnTop` needs KWin: it is what KWin shows for that window, after KWin has confirmed a pin of AIRI in this session. When the state of a window becomes known, also again after a loss, an `always-on-top-enabled` or `always-on-top-disabled` says which one it is. When KWin stops showing the window, for example because it is hidden, when pointer positions contradict KWin, or when KWin no longer confirms the pins of AIRI, one `always-on-top-unavailable` ends what the history said before.
- `size` is known on every host. While `position` is `unavailable`, it is the size that Electron reports for its own window. On native Wayland, that size can be ahead of the compositor. [Operations](#operations-and-outcomes) do not rely on it.
- On native Wayland, `workArea` and `minimized` are `unavailable`, and `minimized` and `restored` are left out. The compositor tells no app what its panels cover or whether a window is minimized.
- `build.commit` belongs to the release whose main process runs. After an update that replaced only the pages, it is `unavailable` until AIRI restarts, and so is the `version` of a nightly.

## Lost records

A window never waits for the disk. The recorder queues at most 1,024 records or 1 MiB, whichever comes first, and writes them one at a time, except at quit. The queue counts the write under way and the window states that each record keeps in case it needs a new segment, so more open windows mean fewer records: about 150 with 20 windows on two displays.

| Loss | What the recorder does | `gap` |
| --- | --- | --- |
| The queue is full | Drops new records until the queue is empty | One `queue-full` for the whole overflow, after the records that were waiting |
| A write fails | Loses that record, keeps the ones behind it, and tries again after 5 seconds or when the user asks | One for the record, in its place and with its time, at the start of a new segment |
| A record is 14 days old when its turn comes, or only later segments could make room for it | Loses it and what waits from before the next record that can be stored | One for each reason, with the time of that next record or of a new observation. `from` and `to` keep the time of the loss. |
| Recording stops while the disk refuses writes | Counts everything that waits and tries once more to report it. If that fails too, ends the segment without `recording-stopped`. | One for each reason, with the time of the stop, or else at the start of the next recording in the same app session |

- `dropped` is exact, also when writing the `gap` fails, with one exception at quit, described below. Each reason has its own count and range, so the ranges of two gaps can overlap.
- After a `gap`, the full state of the windows is known again only at the next `baseline`.
- A quit gives the queue one second. Losses that no `gap` could report by then leave no trace, except that `recording-stopped` is missing and the segment becomes `.interrupted.jsonl`.
- Before each write, the recorder looks at every segment. At quit, one write therefore takes up to 16 waiting records, each still on its own line with its own `seq` and time. It ends before a `gap`, a record that needs a new segment, and a record that an older segment has to go for. If such a write fails halfway, its whole lines stay, and the `gap` counts only the others. The write under way when the second is over can still reach the file.
- If a write of several records fails and the recorder cannot read the length of the file afterwards, it does not know which lines are whole. It counts every record of that write as lost, so `dropped` can include up to 15 records that are still in the file. The numbers of the whole write stay reserved, and the `gap` skips `dropped` more, so `seq` jumps by more than the loss.
- Clearing the history also forgets the losses from before it.

## Reports

A window report is one JSON object that a user saves from Settings > System > Developers. `report.ts` beside the recorder builds it from records that a reader of format 1 accepted. It has its own `version`, 1, and is no segment, so `airi-diagnostics` does not read it. Private files that the user approves are separate copies in the same folder. The report holds nothing about them.

| Field | Meaning |
| --- | --- |
| `format`, `version` | `airi-window-report` and 1 |
| `times` | `relative` or `utc` |
| `range` | `fromMs` and `toMs`, the time that the report covers. The end is exclusive, and never later than the preview, or than the chosen marker when the system clock was set back past it. |
| `snapshot` | `windows`, `displays`, and `externalStage`, as in a [snapshot](#snapshots), with `session`, `offsetMs`, `elapsedMs`, `build`, `os`, `displayBackend`, and `stageMode`. `taken` is `at-marker` for the chosen marker, and only then is its `source` there. For a chosen time, `taken` is `at-export`: the state at the preview, which can be long after the range. |
| `sessions` | The app sessions with events in the range, each with its `build`, `os`, `displayBackend`, `stageMode`, and `events` |
| `unrecorded` | Losses in the range from before the preview that no `gap` in `sessions` reports. A `gap` that the recorder wrote after the preview is not in `sessions`, because it can count later losses too. |
| `problems` | What limited the read, as a `code` and a `count` of lines or segments. The codes are the notices and errors of `airi-diagnostics`, and `waiting-observations` for changes, markers, and the start or end of a recording from before the preview that were not on disk when it was built. A missing, expired, or unreadable segment counts although it can lie outside the range. |

An event is a record without `seq`. A header event also has no `format`, `session`, or `segment`, and no format `version`. The events of a session are in order. `offsetMs` takes the place of `at`, also in `from` and `to` of a `gap`. It counts from the marker, or from the start of the chosen time, by the UTC times of the records, so it also holds between sessions. A change of the system clock shows in `offsetMs` and not in `elapsedMs`. An event with a duration is in the report when any part of it is in the chosen time and it ended before the preview. A `gap` counts from its `from` to its `to`, whenever it was written. If the clock was set back between them, it covers all the time between the two. In the session of the preview, `elapsedMs` decides what came before it, so a change of the system clock neither adds a later event nor removes an earlier one. After such a change, an event from before the preview can have an `offsetMs` past the end of `range`. In other sessions, `at` decides. If the clock was set back when the build changed, the header of the new build can be older than the range. It is then in the report before the first event of that build, with its own `offsetMs` and without its baseline. The chosen marker is only in `snapshot`.

With `relative` times, a report leaves out what tells a date or a time of day:

- `version` and `releaseId` of a build are `omitted`, because AIRI's versions name a month or a day and a release ID is a time. `commit` stays and names the build. It can be `unavailable`, as after an update of the pages without a restart, and then only a report with `utc` times names the build.
- `electron` loses the number of a nightly, and one of four or more digits of an alpha or a beta, because it can be a date: `45.0.0-nightly.20261228` becomes `45.0.0-nightly`, and `45.0.0-beta.3` stays.
- The header and the baseline of a segment that began with `new-day` or `size-limit` are left out, because a segment that ends at midnight shows the time of day. If the build changed there too, both stay, with `build-changed`.

With `utc`, each `offsetMs` has its UTC time beside it as `at`, `range` also has `from` and `to`, and the report keeps everything that this list leaves out.

## Example

```jsonl
{"format":"airi-window-history","version":1,"type":"header","seq":1,"at":"2026-12-28T09:00:00.000Z","elapsedMs":1000,"session":"0123456789abcdef","segment":1,"startedBy":"recording-enabled","build":{"version":"2026.12.0","releaseId":7,"commit":"unavailable","electron":"43.8.13"},"os":"linux","displayBackend":"linux-wayland","stageMode":"window"}
{"type":"baseline","seq":2,"at":"2026-12-28T09:00:00.000Z","elapsedMs":1000,"windows":[],"displays":"unavailable","externalStage":"stopped"}
{"type":"window-changed","seq":3,"at":"2026-12-28T09:00:05.000Z","elapsedMs":6000,"window":{"id":1,"role":"settings"},"change":"focused"}
```
