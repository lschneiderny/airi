# Bound the cost and lifetime of window diagnostics

Status: accepted design for the desktop app. Implementation is pending.

A recorder left running for days can interfere with the window behavior it measures. AIRI gives responsiveness priority over a complete history. Access to live windows ends separately from recording.

## Recording under load

Summarize a drag, resize or animation with its initial and final states, duration and outcome. Preserve intermediate failures and unexpected changes. Use a bounded queue for asynchronous writes. If storage falls behind, drop records and identify the gap in history. Show recording failures in Settings > Developers. A failed recorder must leave startup and window interaction usable.

To explain placement across displays, include dimensions, usable work areas, scale factors and relative arrangement only where the [host can vouch for them](2026-11-08-host-capability-contract.md). Use temporary display identifiers. Omit monitor names, serial numbers and hardware identifiers.

[Window markers](2026-12-28-window-diagnostic-reports.md#what-a-marker-preserves) share the [history limits](2026-12-28-window-diagnostics-access.md#window-history) of 14 days or 256 MiB, including markers saved with recording off. Clearing history removes the markers too. To preserve a marker longer, export a report or archive the recording externally.

## Who can inspect a window

Automatic discovery trusts the local OS user. Another process running as that user could obtain the session credential and read structured results during an authorized [inspection](2026-12-28-window-diagnostics-access.md#live-inspection). Revoke access and invalidate credentials on stop, expiry, restart, update or a detected desktop lock. A new session requires fresh authorization. Some Linux hosts cannot reliably report a lock, so the session timeout still matters.

Keep each screenshot in memory for local review. Release it only after individual approval. Discard AIRI's copy after delivery, rejection or session end. An explicit export or a copy saved by the receiving tool can outlive the session.

## Delivery order

Start with window history, retention, settings and the repository CLI so users can investigate a problem after it happens. Pair the first usable CLI with basic instructions in a temporary skill scaffold. Add UI events, markers and report export next. Introduce read-only live inspection before adding screenshot capture and approval. The [shipping skill](2026-12-28-window-diagnostic-reports.md#who-investigates) and optional network archival stay outside AIRI.
