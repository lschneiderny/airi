# Live inspection protocol

Live inspection lets a program of the same OS user read the current state of AIRI's windows during a session that the user authorized in AIRI. This page defines protocol 1. The [access ADR](../adr/2026-12-28-window-diagnostics-access.md#live-inspection) explains the permission, and the [limits ADR](../adr/2026-12-28-window-diagnostics-limits.md#who-can-inspect-a-window) says whom it trusts.

The app cannot start a session yet. The controls in Developers and the tray, the sources of the window and layout facts, and the live commands of `airi-diagnostics` are still to come. Only tests open an endpoint.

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
    C->>A: status, windows, layout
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

AIRI changes no permissions of a folder that it did not make. `InspectionStartFailureCode` in `files.ts` lists the reasons.

`window-inspection.json` in the profile has mode 0600 and appears in one step:

| Field | Meaning |
| --- | --- |
| `protocol` | 1 |
| `session` | 32 hexadecimal digits, new for each session. It is no secret. |
| `secret` | 32 random bytes as base64url, new for each session |
| `socket` | The absolute path of the socket. A client over SSH can have another `XDG_RUNTIME_DIR`. |
| `expiresAt` | The end of the session in UTC |

A client looks only in the profile that the user chose. It refuses a file, a folder, or a socket that is a link, belongs to someone else, or gives others access, and it deletes nothing. It refuses a profile or a socket folder that others can replace, by the same rules except for the ACLs and volumes of macOS: the command has only Node.js, which cannot read either, so it relies on the check at the start of the session. It also refuses a socket whose folder has the name of another profile, so a copied discovery file leads to no session. The secret proves that the client can read the user's private files. It does not say which program asks. Do not print it, log it, or take it as an argument.

AIRI writes the discovery file under a temporary name, `window-inspection.json.<random>.tmp`, before it makes the socket folder. At the end of a session it removes the folder first and this file last. When the folder cannot be removed, AIRI gives the file a temporary name again, so that no client finds the session, and keeps it. A new session never replaces the file of an earlier one: it renames a file that is still there first, and does not start when it cannot. After a crash or a failed removal, a file in the profile therefore names the folder that stayed. `removeInspectionLeftovers` reads these files at the next start, once the process holds the instance lock of the profile, and removes them and the sockets that they name. It touches only private files of the user with these exact names, and no socket of another profile. On macOS, it follows a discovery file only when the ACL of the file allows nothing, because someone who could write the file could make it name another folder. It leaves everything in a folder that others can replace. It keeps the discovery file until nothing has the path of the socket folder, and tries again at the next start. The secret in a kept file opens nothing, because its session is over.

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
- A `region` is `panel`, `toolbar`, `composer`, `send`, or `recording`. It is `absent`, `unmeasured`, or `measured`. A measured one has `bounds` in CSS pixels of the viewport, `visibility`, `overflow`, `scrollable`, `stacking`, and `interaction`.
- `layout` can also fail with `window-not-found`, `window-closed`, `window-changed` when the page was replaced or crashed during the call, `layout-unavailable` for a page that AIRI does not measure, `layout-busy`, and `layout-timeout`.

No call changes a setting or a window, sends input, or takes a selector or a script. Replies hold no titles, URLs, text of a page, or facts about other apps. AIRI checks each reply against the schema before it leaves, and sends `internal-error` instead of anything else.

### Screenshots

`capture` in the status says whether the release can answer the two capture calls. It is `false` in this release, and both calls answer `capture-unsupported` at once. A client that reads `false` does not ask. `true` grants nothing: the user still selects the window and approves each image.

The shapes are fixed now, so that releases with and without screenshots can talk. `requestCapture` waits for the review by the user. `readCaptureChunk` then reads the PNG in order, at most 8 KiB for each chunk as base64, from `offset` 0 until `next` is `null`. An image has at most 16 MiB.

- `requestCapture` can fail with the three window codes of `layout`, `capture-not-selected`, `capture-unavailable` for a window that is hidden, minimized, or never captured, `capture-busy`, `capture-rejected`, `capture-timeout`, `capture-too-large`, and `capture-failed`.
- `readCaptureChunk` can fail with `capture-ended` when AIRI holds no such image for this connection, and `capture-out-of-order`.
