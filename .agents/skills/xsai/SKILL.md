---
name: xsai
description: Use when editing existing xsai or @xsai integrations in AIRI providers, chat, speech, or transcription.
---

# AIRI xsAI Integrations

- Inspect the installed dependency version, existing imports, and provider wiring before changing an integration.
- Preserve granular @xsai packages versus the umbrella xsai package unless the task requires a change.
- Use the project's existing schema library and configuration ownership.
- Obtain endpoints, models, and credentials through the existing provider configuration or main-process transport.
- Do not prescribe a new credential storage mechanism or hardcode secrets in examples.
- Check installed types and official documentation before relying on version-sensitive API examples. The installed xsAI is v1, so v0 examples do not apply.
- Keep OpenAI-compatible integrations distinct from provider-specific APIs. Do not replace the provider layer as part of a local edit.

## Task References

Read only the skill needed for the changed behavior:

| Task | Skill |
| --- | --- |
| Text, tools, structured output, text events | `xsai-text` |
| Speech and transcription | `xsai-audio` |
| Classification, routing, rating with typed answers | `xsai-decide` |
| Embedding vectors | `xsai-embed` |
| Image generation | `xsai-image` |
| Model lists | `xsai-model` |
| Migrating from xsAI v0 to v1 | `xsai-migrate-v1` |
