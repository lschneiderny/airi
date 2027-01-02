# Find a provider from unconfigured Chat

The warning above the composer opens the Chat provider catalog. Deployment filters distinguish local and cloud options.

## Sub-features

- `providers-open` opens the catalog in Settings from the warning.
- `providers-local` narrows the catalog to local providers.
- `providers-cloud` replaces the local results with cloud providers.

## How to get to it (user POV)

In floating Chat, choose Open provider settings under Chat provider isn't configured. On the Chat tab, use the Deployment buttons.

## Driving it with Vishot

Preconditions:

- The [baseline](README.md) has no configured provider. The warning is visible and Computer tools is closed.

Run `.agents/skills/verify-airi/run` and check the Settings sequence.

- **Open.** `chat.getByRole('button', { name: 'Open provider settings', exact: true }).click()` opens a separate Settings window at `#/settings/providers`. In `providers-all.png` the Chat tab is active, both filters show All and the catalog includes OpenRouter and Ollama.
- **Local.** `settings.getByRole('button', { name: 'Local', exact: true }).click()` keeps Ollama and removes OpenRouter. Check `providers-local.png` and the wait for OpenRouter to be hidden.
- **Cloud.** `settings.getByRole('button', { name: 'Cloud', exact: true }).click()` restores OpenRouter and removes Ollama. Check `providers-cloud.png` and the wait for Ollama to be hidden. Pricing stays on All throughout.

## Gotchas

- A configured profile can hide the warning. Opening Settings directly cannot prove the handoff from Chat.
- The category description mentions both providers even when filtered. Match exact card titles. A cropped screenshot alone cannot prove that a card disappeared.
