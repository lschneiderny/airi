# Let users mark a window problem and investigate it later

Status: accepted design for the desktop app. Implementation is pending.

Opening Settings can dismiss a popover or move focus before the user records the problem. The tray offers a quick way to mark the problem or start and stop [live inspection](2026-12-28-window-diagnostics-access.md#live-inspection). Settings > Developers owns configuration and history management. Dedicated shortcuts can wait.

## What a marker preserves

A window marker saves the time and a structured snapshot of AIRI windows when the user marks a problem. It needs no description or screenshot. With recording off, the marker saves just that observation and leaves recording off.

An unchanged window can stay misplaced for hours. To make each segment understandable on its own, capture the state of existing windows when recording starts and at the start of each segment. Capture each new window at creation. Record subsequent changes as events without periodic polling. Distinguish success, failure, timeout, supersession and an unverifiable outcome with predefined codes. Omit raw exception text.

An update can change the running bundle without replacing the installer. Identify each session by the running bundle version and, when available, the Git commit. Include the Electron version, OS family, display backend and stage host mode. Omit hardware identifiers, user names, installation paths and branch names.

## What leaves AIRI

The user can export a report from AIRI with a snapshot, build information and a selected interval of window history. Default to relative times. Screenshots, logs and traces each require explicit selection and review.

The repository CLI can read saved history, including the active segment, without opening AIRI or starting an inspection. For live queries it discovers a temporary session credential under the same OS user and authenticates locally. This does not establish the identity of a specific tool running as that user.

Live queries can report dimensions, visibility, overflow, scrollability, stacking and interaction availability for predefined regions and controls. Exclude rendered text, arbitrary DOM attributes and form contents. Selecting an AIRI window permits capture requests for that window during the session. AIRI shows the user a local preview of each capture and releases the image to the requesting tool only after approval.

## Who investigates

The desktop app and repository CLI work independently of any agent. A user-invoked skill in Fleet can use the CLI, check the relevant code and existing issues, and present a diagnosis. The user decides whether to pursue a fix or file an issue. Publication always requires an explicit request. The user will write the shipping skill. A pre-release scaffold may contain basic usage instructions only.
