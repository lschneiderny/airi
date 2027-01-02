# AIRI desktop verification map

Use [Launch and Doctor](../SKILL.md#launch) once per run. The recipes share a fresh English profile with the starter character, floating Chat and no provider. Onboarding is already complete. The display and private loopback belong to this run.

| Feature | Entry point | Proof |
| --- | --- | --- |
| [Chat draft](chat-draft.md) | Controls Island, Open Chat | Draft visible, then composer empty |
| [Approval defaults](computer-tools.md) | Computer tools in the composer | Both lanes ask each time, Escape preserves the draft |
| [Provider discovery from Chat](providers.md) | Open provider settings in the warning | All, Local and Cloud show the corresponding cards |

Run `.agents/skills/verify-airi/run` once for the table. Each recipe names the actions that command performs in the [scenario](../../../../packages/scenarios-stage-tamagotchi-electron/src/scenarios/chat-first-run.ts). Inspect the named captures and `actions.log` together. Keep the feature ID and entry point with each result.

A missing prerequisite fails the affected journey. Record the attempted action, missing state and last evidence. Mark later steps that never ran as unverified. Cover every listed entry point before claiming a feature passed. Add new entry points and their proof to the matching recipe when the UI changes.
