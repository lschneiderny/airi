# Ship the diagnostic CLI with AIRI

Status: accepted design for the desktop app. Implementation is pending.

The machine running AIRI may have no source checkout or development tools. Ship a standalone diagnostic client with the desktop app. This replaces the repository CLI requirement in the [delivery order](2026-12-28-window-diagnostics-limits.md#delivery-order) and [report workflow](2026-12-28-window-diagnostic-reports.md#what-leaves-airi) starting with the first usable CLI.

The client reads local history or a supplied recording directory without launching AIRI. A developer can analyze copied recordings on another machine. Source inspection, Git history and more involved analysis can stay in the repository.

For [live inspection](2026-12-28-window-diagnostics-access.md#live-inspection), run the client on the AIRI machine as the same OS user. A remote caller can use an existing SSH connection to run it there. The client authenticates locally, and the session credential stays on that machine. AIRI exposes no network listener for diagnostics. Session authorization and individual screenshot approval still happen in AIRI.

The client must leave the running UI undisturbed. An ordinary second launch can focus the affected window. The running bundle can also be newer than the installer, so an exact match between client and app build numbers cannot be a prerequisite for a query.
