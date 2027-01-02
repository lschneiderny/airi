# Compose a draft in floating Chat

Open Chat from the stage and edit a message before choosing a provider.

## Sub-features

- `draft-open` opens a separate floating Chat window.
- `draft-edit` accepts an unsent message and lets the user clear it.

## How to get to it (user POV)

Choose Open Chat on the Controls Island beside the character.

## Driving it with Vishot

Preconditions:

- The [baseline](README.md) is ready and floating Chat is closed.

Run `.agents/skills/verify-airi/run` and check these actions.

- **Open Chat.** `stage.getByTestId('controls-island-chat').click()` opens `#/chat-floating`. The new window has an editable textbox and an Open provider settings button.
- **Type.** `composer.fill('Unsent draft')` puts the text in the textbox. In `chat-draft.png` the draft and send arrow are visible. No message appears in history.
- **Clear.** After the [Computer tools](computer-tools.md) round trip, `composer.clear()` restores the placeholder and inactive send arrow in `chat-cleared.png`. History stays empty.

## Gotchas

- The warning about a missing provider is expected. Sending a message requires a configured provider and a separate journey.
- The stage button toggles floating Chat. Clicking twice can hide the window you just opened.
