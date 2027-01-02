# Inspect Computer tools

Read the default approval choices for commands and desktop actions without granting access or losing a draft.

## Sub-features

- `approval-open` shows both approval groups and their current choices.
- `approval-dismiss` returns to the same unsent text.

## How to get to it (user POV)

In floating Chat, choose the monitor button labeled Computer tools below the draft.

## Driving it with Vishot

Preconditions:

- The [Chat draft](chat-draft.md) contains `Unsent draft` on a fresh profile.

Run `.agents/skills/verify-airi/run` and check the middle of the Chat sequence.

- **Inspect.** `chat.getByTestId('approval-menu-trigger').click()` opens the picker. In `chat-approvals.png`, Command and Computer Use each show Each time, Auto and Full. Both Each time radios must be selected. Check `approval-terminal-ask` and `approval-computer_use-ask` for `aria-checked="true"`.
- **Dismiss.** `chat.keyboard.press('Escape')` hides the picker. Require `Escape closed Computer tools and preserved the draft` in `actions.log`. The scenario reads the textbox before clearing it. Check that the menu is gone in `chat-cleared.png`.

## Gotchas

- The Bundled Terminal notice can appear on a fresh profile. This journey inspects defaults only. An Auto request without a terminal workspace can show an alert. Record that as a failed grant if testing Auto.
- Closing the chat window would also hide the picker. The textbox must still be readable in the same window.
