# Keep window history and live inspection independent

Status: accepted design for the desktop app. Implementation is pending.

An AIRI window can move while the user is away. Hours later, its current position may show the problem without explaining which operation caused it. A user who encounters a problem with recording off still needs to inspect the window before restarting AIRI.

## Two independent permissions

- **Window history** is an optional, continuous record of changes to AIRI windows and their UI. Each entry describes a state change or the outcome of an operation. Recording continues while the user is away.
- **Live inspection** is an authorized read of the current state of AIRI windows and their UI. It works with recording off. Enabling window history grants no live access.

Both belong to [local diagnostics](2026-12-28-local-diagnostics-consent.md). The existing IO tracer and performance recorder keep their controls, defaults, persistence and development overrides. A user can investigate a problem with AIRI alone. Agent integration, network archival and issue filing belong in external tools.

## What a recording can reveal

The user can share structured window history without first removing private content. Limit each event to a fixed set of fields and values at collection time. For example, AIRI can record that floating chat lost focus. The identity of the window that took focus stays out, even as a hash. Timing can still reveal when someone used AIRI.

Keep the [situation](../context/glossary.md#situation), raw sensor samples and host verification facts in memory. Exclude other applications' identities, categories, titles and URLs, individual clicks, keystrokes, pointer paths, conversations and field contents. A completed drag can explain a placement change without a trace of the pointer.

Screenshots, detailed traces and application logs can contain private content. Keep them separate from structured window history and require explicit selection and review before sharing them.
