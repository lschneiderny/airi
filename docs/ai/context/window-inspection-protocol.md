# Live inspection protocol

Live inspection lets a program of the same OS user read the current state of AIRI's windows during a session that the user authorized in AIRI. This page defines protocol 1. The [access ADR](../adr/2026-12-28-window-diagnostics-access.md#live-inspection) explains the permission, and the [limits ADR](../adr/2026-12-28-window-diagnostics-limits.md#who-can-inspect-a-window) says whom it trusts.

The user starts a session in Settings > Developers or from the tray. The [live commands](../../../apps/stage-tamagotchi/README.md#live-commands) of `airi-diagnostics` read it.

The schemas in `apps/stage-tamagotchi/src/shared/window-inspection/protocol.ts` are the exact contract, and `src/shared/eventa/window-inspection.ts` names the calls. `InspectionEndpoint` in `src/main/services/airi/window-inspection/endpoint.ts` answers them. `connectInspection` in `src/main/diagnostics/inspection/client.ts` asks, and needs no Electron.

```mermaid
sequenceDiagram
  participant C as Client
  participant P as Profile folder
  participant A as AIRI
  A->>P: temporary file: path of the socket, new secret
  A->>A: private folder, socket
  A->>P: rename to window-inspection.json
  C->>P: read and check
  C->>A: authenticate (protocol, session, secret)
  A-->>C: protocol, session
  loop one call at a time
    C->>A: status, windows, layout, requestCapture, readCaptureChunk
    A-->>C: checked reply
  end
  A->>P: close: end connections, remove the socket folder, then the file
```

## Versions

Protocol 1 is frozen once it is on `main`. A change to a vocabulary, a shape, a limit, or a meaning needs a new protocol number and a decision about which numbers each side supports. Both sides support only 1. The number is independent of the app version and of the [window history format](window-history-format.md), whose window, display, and build facts protocol 1 reuses.

These parts stay the same in every protocol, so that two releases can tell each other what they speak:

- The discovery file and the authentication request have a positive integer `protocol`. Each side reads it before it checks anything else in them.
- The name of the authentication call is `airi:window-inspection:authenticate`.
- The refusal of a protocol is `{ "ok": false, "code": "unsupported-protocol", "encountered": 2, "supported": [1] }`. `encountered` is the protocol of the refused request. The order of `supported` has no meaning.

## Lifetime of a session

`InspectionSession` in `src/main/services/airi/window-inspection/session.ts` owns the one session of a profile. It does not depend on window history: neither one turns the other on or off.

- `start` opens a session of 15 minutes. A second `start` leaves the running session as it is.
- `renew` moves the end to 15 minutes from now, in the discovery file too. Clients stay connected and keep the secret. If AIRI cannot write the file, the earlier end holds.
- AIRI checks the end at each connection and call, and again before it sends an answer that took time. A timer that runs late gives no one more time.
- After an end, only another `start` gives access, with a new session, secret, and socket. A client cannot start or renew a session.

These events end a session:

| Event | How AIRI learns of it |
| --- | --- |
| The user stops it, or its time is over | The controls, the timer, and the checks above |
| "Delete all data" | `windowHistoryBeforeErase`, which the window sends once the deletion may start and before it deletes anything. The access ends also when the deletion then fails or hangs. `windowHistoryErase` ends a session that began meanwhile. A deletion that an import refuses ends nothing. Main takes both calls only from Settings > Data, as [State persistence](state-persistence.md) says. |
| Screen lock | On Linux, logind or the ScreenSaver service through the desktop bridge. On macOS, the event of Electron. |
| Lock detection is lost | The Linux source stops answering or leaves the bus after it had answered |
| Suspend | The event of Electron |
| Update, page change, rollback, or restart by the updater | `onLeaveBundle` in `src/main/services/electron/auto-updater.ts`. The launcher ends the process without the quit hooks, so this runs in its own events. When new pages do not report healthy in time, the launcher announces it before it begins to roll back. That needs [a patch of the launcher](../../../patches/README.md#ergosphere-itelectron-0017), which only an installer brings. |
| Quit | The first step of the shutdown. No session starts after it. |

`end` is synchronous. It refuses new answers, aborts reads under way, ends the connections, closes the socket, and removes the files before it returns. When the socket folder cannot be removed, AIRI hides the discovery file from clients instead, as [Discovery](#discovery) says. Nothing that takes time comes before it.

AIRI refuses a start while it knows that the screen is locked. Some Linux desktops report no lock. The state then has `lockDetection: 'unavailable'`, a session can start, and only the other events end it. macOS reports changes only, so AIRI takes the screen as unlocked until the first event.

## Who can control a session

Only the user in AIRI can start, renew, or stop a session, from the tray or from Settings > Developers, and select windows for [screenshots](#screenshots) or bring a review to the front, from Settings > Developers alone. The items of the tray (`src/main/tray/live-inspection.ts`) call the session in main. `setupInspectionControls` in `src/main/services/airi/window-inspection/controls.ts` takes these requests from a page, and rejects each one unless all of this holds:

- The main frame of a window of AIRI sent it. A frame inside a page, such as the UI of an extension, is refused.
- The window shows: it is not hidden, and not minimized. Wayland does not tell whether a window is minimized, so there only the first counts.
- Settings show in that window now, where the fullscreen mode puts them.
- The current document of the window last reported Developers, and the address of the window is `/settings/system/developer`. The devtools pages that open from Developers are refused.

Every window can read whether a session is on, when it ends, why the last one ended, whether AIRI can detect a screen lock, which windows are selected for screenshots, and the state of the last request for one. The secret and the path of the socket are not part of that state. The socket has no handler for a start, a renewal, a stop, or a selection.

## Discovery

A session has one Unix socket and no network listener. AIRI makes the socket `s` in a new folder `airi-inspect-<profile>-<random>`. `<profile>` is the first 16 hexadecimal digits of the SHA-256 of the profile's real path, and `<random>` is 8 random ones. The name of the folder is in no reply.

| System | Where the folder is |
| --- | --- |
| Linux | `XDG_RUNTIME_DIR` |
| macOS | The temporary folder of the app |

The folder has mode 0700 and the socket 0600. A session does not start when the place is missing, is not a folder of the user alone, or makes the socket path longer than the system takes (107 bytes on Linux, 103 on macOS). It also does not start when another user could replace the profile, the place of the socket folder, or anything on the way to them. AIRI resolves each of the two paths once, uses only the real paths from then on, also for the name of the socket folder, and checks each folder from the root down:

- The profile and the place of the socket folder belong to the user. A folder above them belongs to the user or to root.
- The mode of none of them lets the group or others write. Above the two, a sticky folder such as `/tmp` is fine, because only the owner of an entry can replace it there. On Linux, the mode also covers what an ACL allows.
- On macOS, an ACL gives nobody more than reading. The new discovery file and the socket folder can inherit an ACL, and theirs must allow nothing at all. AIRI checks the file before it writes the secret. An entry that only denies something is fine, such as the one on a home folder. An entry for the user alone is refused too, because AIRI does not look up whom it names. AIRI also refuses an ACL that it cannot read.
- On macOS, the volume of each folder keeps the owners of its files. A volume mounted with "Ignore ownership on this volume", as an external disk can be, shows every user its files as their own, so a mode of 0600 keeps nobody out there. AIRI also refuses a volume whose flags it cannot read.

AIRI changes no permissions of a folder that it did not make. `InspectionStartFailureCode` in `src/shared/eventa/window-inspection-controls.ts` lists the reasons.

`window-inspection.json` in the profile has mode 0600 and appears in one step:

| Field | Meaning |
| --- | --- |
| `protocol` | 1 |
| `session` | 32 hexadecimal digits, new for each session. It is no secret. |
| `secret` | 32 random bytes as base64url, new for each session |
| `socket` | The absolute path of the socket. A client over SSH can have another `XDG_RUNTIME_DIR`. |
| `expiresAt` | The end of the session in UTC. A renewal replaces the file with a later one. |

A client looks only in the profile that the user chose. It refuses a file, a folder, or a socket that is a link, belongs to someone else, or gives others access, and it deletes nothing. It refuses a profile or a socket folder that others can replace, by the same rules except for the ACLs and volumes of macOS: the command has only Node.js, which cannot read either, so it relies on the check at the start of the session. It also refuses a socket whose folder has the name of another profile, so a copied discovery file leads to no session. The secret proves that the client can read the user's private files. It does not say which program asks. Do not print it, log it, or take it as an argument.

AIRI writes the discovery file under a temporary name, `window-inspection.json.<random>.tmp`, before it makes the socket folder. At the end of a session it removes the folder first and this file last. When the folder cannot be removed, AIRI gives the file a temporary name again, so that no client finds the session, and keeps it. A renewal writes a temporary file too, in the folder that the session opened, and puts it in the place of the published one in one step. If either step fails, AIRI removes only the temporary file. A new session never replaces the file of an earlier one: it renames a file that is still there first, and does not start when it cannot. After a crash or a failed removal, a file in the profile therefore names the folder that stayed. `InspectionSession` reads these files at the next start of the app, once the process holds the instance lock of the profile, and removes them and the sockets that they name. It touches only private files of the user with these exact names, and no socket of another profile. On macOS, it follows a discovery file only when the ACL of the file allows nothing, because someone who could write the file could make it name another folder. It leaves everything in a folder that others can replace. It keeps the discovery file until nothing has the path of the socket folder, and tries again at the next start. The secret in a kept file opens nothing, because its session is over.

## Connection

Each call is an Eventa invoke in newline-delimited JSON, as `@moeru/eventa/adapters/unix-socket` writes it. Streams and cancellations are not part of the protocol: a client that no longer wants an answer closes the connection.

| Limit | Value |
| --- | --- |
| Connections at a time | 4. AIRI closes a fifth one without an answer. |
| Time to authenticate | 3 seconds |
| Time without a call | 30 seconds. A call under way does not count, so a review by the user can take longer. |
| Calls under way on one connection | 1. A second one gets `busy`. |
| Frame, in either direction | 32 KiB. Eventa writes the content twice, so the JSON of a reply has at most 15 KiB. |

AIRI answers nothing before the authentication, and allows one attempt for each connection. It ends the connection after a refused authentication, an `invalid-request`, a frame that is too long or no JSON, and when the client does not read its replies. After a refusal, it answers no other request of that connection, also not one that it had already received or a call under way. A request that arrives after a time in the table gets no answer. When a session ends, every connection ends at once without a reply, also during a call.

The protocol gives no reason for the end of a connection. `airi-diagnostics` compares the clock with the last end that it knows, from the discovery file or a later `status`:

- Before that end, the failure is `connection-lost`.
- After it, the command reads the discovery file once more. A later end of the same session is a renewal, and the failure stays `connection-lost` until that end. Otherwise it is `session-expired`. The file of a new session does not extend the earlier one.
- A renewal that the command did not see before AIRI removed the file is lost. If such a session is stopped after the earlier end, the command reports `session-expired`.
- A command that starts after AIRI removed the file reports `no-session`, whatever ended the session. It never connects again by itself.

The reply to the authentication is `{ "ok": true, "protocol": 1, "session": "…" }`. The client compares `session` with the discovery file. A refusal is `unsupported-protocol`, `invalid-request` for a missing or malformed member, or `unauthorized` for a wrong secret or session.

## Calls

Every reply has `ok`. With `false`, it has a `code` and nothing else. Every call can fail with `invalid-request`, `busy`, or `internal-error`.

| Call | Request | Reply |
| --- | --- | --- |
| `status` | `{}` | `session`, `expiresAt`, `capture`, and the running app: `build`, `os`, `displayBackend`, `stageMode` |
| `windows` | `after`: `null` or the `next` of the page before | `windows`, `displays`, `externalStage`, `next` |
| `layout` | `window`: an ID from `windows` | `window`, `viewport`, `regions` |
| `requestCapture` | `window` | `capture`, `window`, `width`, `height`, `bytes` |
| `readCaptureChunk` | `capture`, `offset` | `offset`, `data`, `next` |

- `build` is what runs now. After an update of the pages without a restart, it differs from the build of the installed command.
- `windows` come in the order of their IDs, which count up during a run of the app. Each has the fields of a [window state](window-history-format.md#snapshots). A window that opens or closes between two pages can be missing or stay listed. `displays` and `externalStage` are on every page. With more than 16 displays, `displays` is `unavailable`. The preview of a screenshot is in no list. When a window of the page does not fit the schema, or not even one window fits into the reply, the call fails with `internal-error`.
- A `region` is `panel`, `toolbar`, `composer`, `send`, or `recording`. It is `absent`, `unmeasured`, or `measured`. [Layout](#layout) explains the values.
- `layout` can also fail with `window-not-found`, `window-closed`, `window-changed`, `layout-unavailable`, `layout-busy`, and `layout-timeout`. [Layout](#layout) says when.

No call changes a setting or a window, sends input, or takes a selector or a script. Replies hold no titles, URLs, text of a page, or facts about other apps. AIRI checks each reply against the schema before it leaves, and sends `internal-error` instead of anything else.

### Layout

AIRI measures three surfaces. A part that a surface never has is `absent`, as is one that the page does not have now, such as the send button while a stop button is in its place.

| Surface | Windows | `panel` | `toolbar` | `composer`, `send` | `recording` |
| --- | --- | --- | --- | --- | --- |
| Stage | `stage`, and `main` while it shows no settings | The frame of the character | Controls Island | `absent` | Its microphone button |
| Floating chat | `floating-chat` | The conversation, without the column beside it | The island with the chat buttons, or the dock of the message feed | The composer and its send button | The voice button of the composer |
| Developers | `settings`, and `main` and `workspace` while they show the settings | The scroll area of the page | The page header | `absent` | `absent` |

Every other page is `layout-unavailable`, also one that has not loaded or has crashed. The devtools pages have the destination `developers` in the window list, and AIRI does not measure them.

| Value | Meaning |
| --- | --- |
| `unmeasured`, as the state | The page has the part, and AIRI cannot follow its layout, for example under a clip path that is no rectangle. |
| `bounds` | The whole box in CSS pixels of the viewport, after transforms, also where something cuts it |
| `visibility` | `hidden` is not drawn: no box, no size, `visibility`, or full transparency. `outside` lies wholly beyond the window or what a container shows, and `clipped` in part. |
| `overflow`, `scrollable` | Whether the content is larger than the box of the part itself, and whether the user can scroll that box. A scroll area inside the part does not count. |
| `stacking` | What a pointer meets at 25 points of the seen part. AIRI does not see a layer that lets the pointer through, or something between the points. It is `unmeasured` when no point is seen, or when the part takes no pointer. |
| `interaction` | `disabled` is a disabled button or a read-only field. `blocked` is a control that is hidden, outside, covered whole, inert, or without pointer input, for example behind a modal dialog. For the composer, this is about its text field. `panel` and `toolbar` are `not-interactive`. |

A part can be `available` in a window that is hidden or lets the pointer through as a whole. The window list has the first fact, and no reply has the second.

`WindowLayouts` in `src/main/services/airi/window-inspection/layout.ts` asks the page over the Eventa context of its window. It sends only the name of the surface. `useInspectedSurface` in `src/renderer/bridges/window-layout.ts` holds the elements that the components of the page named, and `measureRegion` in `src/renderer/utils/region-layout.ts` reads them once, without a change of the page.

- Main asks a window once at a time. Another client gets `layout-busy` meanwhile.
- After one second, the call ends with `layout-timeout`. A later answer is dropped.
- `window-changed` means that the page navigated, reloaded, or crashed during the call, or that the main or the workspace window showed another surface. A move to another page of the app counts too. Ask again.
- `window-closed` is for a window that closed before or during the call, and `window-not-found` for an ID that no window of this run had, or for the review of a screenshot, open or closed.
- When the session ends or the client leaves, main stops waiting.
- Main refuses an answer with anything beyond the numbers and codes of this protocol as `internal-error`. No layout enters the window history.

### Screenshots

`capture` in the status says whether the release can answer the two capture calls. It is `true` in this release, and it grants nothing: the user still selects the window and approves each image. An earlier release of protocol 1 has `false`, and answers both calls with `capture-unsupported`. A client that reads `false` does not ask. All other calls work between the two.

`requestCapture` waits for the review by the user, so its answer can take 70 seconds. `readCaptureChunk` then reads the PNG in order, at most 8 KiB for each chunk as base64, from `offset` 0 until `next` is `null`. An image has at most 16 MiB.

- `capture` is a random name for one approved image. It works only on the connection that asked, and any other connection gets `capture-ended`.
- AIRI hands over each part once. An `offset` other than the last `next` gets `capture-out-of-order` and no bytes, and the transfer goes on.
- After the last part, AIRI holds no image, and each further read gets `capture-ended`. The next image needs a new `requestCapture` and a new approval.

The user selects windows in Settings > Developers while a session is on. `InspectionCaptures` in `src/main/services/airi/window-inspection/captures.ts` holds the selection in memory, and each session has its own, so every session starts with no window selected. A selection permits a request and sends nothing.

- The list names each window by its role and its ID alone, never by its title.
- A window without a role, the hidden window of Beat Sync, the desktop overlay, and the review of a screenshot are never captured, so they are not in the list. A window whose page crashed is not in it either.
- Only a window that shows can be selected. A selected window that hides or minimizes stays selected, and the user can still remove it. For a screenshot, main needs Electron to say that the window is visible and not minimized. It checks this at the selection, at the request, before the review opens, at the approval, and before each part of the image that it hands over. A window that Electron calls minimized is refused on Wayland too, and so is one that Electron gives no answer about.
- Wayland does not tell an app when the desktop minimizes, covers, or moves a window to another workspace. AIRI refuses only what Electron reports, so a request can still get the page of a window that the user cannot see there. The user reviews each image either way.
- A selection is for the page that the user saw. It goes when that page moves to another page of the app, reloads, or crashes, and when the window closes. It also goes when the fullscreen mode opens, closes, or shows another surface in the window, such as the chat in place of Developers, which is no navigation. The page reports the surface to main, and that report can only take a selection away. A window that opens again has a new ID.
- Main gives each page in the list a number that no other page or session has, and a selection must bring the number of its row. A press on a row whose page has changed since, or that is from an earlier session, selects nothing.
- The end of the session, for any reason, removes the whole selection.

`InspectionCaptures.request` takes one screenshot for one waiting program. `InspectionEndpoint` calls it for `requestCapture`, with a signal that aborts when that connection or the session ends.

```mermaid
stateDiagram-v2
  [*] --> Capture: request for a selected window
  Capture --> Review: the PNG is in memory
  Review --> Transfer: the user approves
  Transfer --> [*]: the program has the last byte
  Capture --> [*]: refused, or permission lost
  Review --> [*]: rejected, 60 seconds, or permission lost
  Transfer --> [*]: 30 seconds without a read, or permission lost
```

- A session has one request at a time, from the capture to the last byte of the transfer. Another one gets `capture-busy`. Main checks the selection and the visibility of the window, then takes the picture with `webContents.capturePage`. It does not show, focus, or move the window, and never lists or captures the screen or other apps.
- Main encodes the picture once, as a PNG in memory. An image over 16 MiB ends the request with `capture-too-large`. The picture itself may take 10 seconds.
- Electron cannot cancel a picture. When a request ends before its picture is there, the caller gets the answer at once, and main drops the picture when it comes. Until then, the session answers every other request with `capture-busy`. If Electron never finishes, only a new session can take a screenshot.
- The user then has 60 seconds, by the clock of main, to look at the exact PNG in a window with the role `capture-preview` (`src/main/windows/capture-preview/index.ts`). It opens without taking the focus where the desktop allows that. Its page has no store, no router, and no database, and main answers only the main frame of this window.
- The review shows the whole image, scaled to fit or in its actual size, with the kind and the number of its window. It says that the program can keep its copy, and that the image has no window frame and no other windows. The page of a window is all that it shows: what the desktop adds, such as the frame, a shadow, or a blur, is not part of it.
- AIRI asks the system to keep the review out of recordings. No system promises it, and Linux has no such protection.
- The user approves or rejects the image in the review. The focus starts on the image, so a key press that was meant for another window decides nothing. The button for the approval works only while the image shows. Main takes a decision only from the main frame of the open review, and an approval only while that window shows, by the same check as for the selected window, and after its page got the image. A page that reloads has to get the image again. The first decision counts.
- An approval is for these bytes, once, and for the program that asked. `request` returns an `ApprovedCapture` to that caller alone, and the endpoint keeps it with the connection. Its `read` hands over copies of the bytes in order, and drops the image with the last one. The next image needs a new request and a new decision.
- The program has 30 seconds for its first read and after each part. Then main drops the image, also when that program still makes other calls.
- These end the request at once, also during the capture or the transfer, close the review, and drop the image: a rejection, a closed review, the end of the time, a removed selection, a window that hides, changes its page, crashes, or closes, a client that leaves, and the end of the session. Main takes the image back before it closes the review. When the system cannot close that window, main hides it and loads an empty page in it.
- An event or a timer can come late. So main checks the session, the selection, and the window again when the picture arrives, at the approval, and before each part that it hands over. An approval after the 60 seconds counts as `capture-timeout`.
- While a review waits, Settings > Developers names its window, shows the time that is left, and can bring the review to the front. That gives the review the focus and decides nothing. After a request that brought no image, Developers says why, until the next request or the end of the session. When an approved transfer stops early, Developers says that the program can have a part of the image. It says nothing about a rejection or another action of the user, and nothing about a request that main refused at once.
- AIRI writes the image nowhere. The window history records the review as it records other windows, such as its opening and closing, and nothing about the image or the decision.

The codes of both calls:

- `requestCapture` can fail with the three window codes of `layout`, `capture-not-selected`, `capture-unavailable` for a window that is hidden, minimized, or never captured, `capture-busy`, `capture-rejected` for a rejection or a closed review, `capture-timeout`, `capture-too-large`, and `capture-failed`.
- `readCaptureChunk` can fail with `capture-ended` when AIRI holds no such image for this connection, and `capture-out-of-order`.
