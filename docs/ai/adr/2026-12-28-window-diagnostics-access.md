# Keep window history readable offline and limit live access to a session

Status: accepted design for the desktop app. Implementation is pending.

An investigation can span an update or start after AIRI has closed. The [two permissions](2026-12-28-window-diagnostics.md#two-independent-permissions) have different lifetimes because reading yesterday’s events requires no access to what a window shows today.

## Window history

Recording starts off in every build. Settings > Developers shows whether it is running. AIRI remembers the user's choice across restarts and updates. Stopping preserves earlier events for investigation. The user can clear history separately. Delete all data stops recording and removes local window history. Copies made by external tools have their own retention rules.

Keep at most 14 days or 256 MiB of history, whichever limit comes first. Use documented, versioned JSON Lines files so a repository CLI can filter, summarize and correlate events offline and external tools can archive completed files. Store UTC timestamps for correlation and elapsed time within each app session. Offer relative times on export so a public report can omit dates and times of day.

### What identifies a window

Cover every AIRI window with a predefined role and an identifier that lasts only for the app session. A widget URL can contain an arbitrary identifier. Exclude raw URLs, titles, query parameters and user-defined identifiers, even for AIRI windows.

Record predefined navigation destinations, dialog lifecycle changes and the outcomes of predefined application actions. Exclude arbitrary component state and input values. For window operations, record the request, observed outcome and elapsed time. Keep platform-specific collection in the Linux and macOS adapters. Follow the [host capability contract](2026-11-08-host-capability-contract.md) and mark an untrusted position as unavailable.

## Live inspection

The user starts a 15-minute session in AIRI and can renew it or stop it immediately. The inspection endpoint exists only during the session. It exposes a fixed set of read-only window and layout queries. It cannot run arbitrary JavaScript, expose raw browser debugging, simulate input, change settings or manipulate windows. Reproduce problems in isolated QA sessions.

Screenshot access starts off. The user can authorize capture of selected AIRI windows for the current session. Whole-desktop capture is out of scope. A grant to capture a window leaves [review before sharing](2026-12-28-window-diagnostics.md#what-a-recording-can-reveal) in place.
