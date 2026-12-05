# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase. This repo is single-context.

## Before exploring, read these

- **`docs/ai/context/glossary.md`**: the domain glossary for the client code. Its definitions win over the ADRs.
- **`docs/ai/adr/`**: client ADRs. Read the ones that touch the area you're about to work in.
- **`server/docs/ai/adr/`**: hosted backend ADRs, for server work only.

ADRs are history: do not edit their bodies. Current rules live in `docs/ai/context/`.

If a file you expect doesn't exist, **proceed silently**. Don't flag its absence; don't suggest creating it upfront. The `/domain-modeling` skill adds terms and decisions when they actually get resolved, in the paths above, not in a root `GLOSSARY.md` or `docs/adr/`.

## Use the glossary's vocabulary

When your output names a domain concept (in an issue title, a refactor proposal, a hypothesis, a test name), use the term as defined in `docs/ai/context/glossary.md`. Don't drift to synonyms the glossary explicitly avoids.

If the concept you need isn't in the glossary yet, that's a signal: either you're inventing language the project doesn't use (reconsider) or there's a real gap (note it for `/domain-modeling`).

## Flag ADR conflicts

If your output contradicts an existing ADR, surface it explicitly rather than silently overriding:

> _Contradicts the character mind ADR (2026-11-17), but worth reopening because…_
