# A web host for a phone, with demo mode

Status: accepted

## Context

The fork supports one app, the Electron desktop app. The owner wants to show the character to people in person without a laptop. A phone is always at hand, and the character's motion, mind, chat, memory, and voice pipeline are shared packages that do not depend on Electron.

The fork retired `apps/stage-web` on 2026-11-16 and `apps/stage-pocket` on 2026-11-04. Upstream still develops both. The fork also removed upstream's account features, which upstream's web app imports.

The owner's Live2D model has a license that allows showing the character and forbids distributing the model file. A web page that sends the file to a visitor's browser distributes it, with or without encryption.

The fork's character runs on local models: a local chat model and a local voice. A phone cannot run them.

## Decision

### 1. A new app at `apps/stage-web-host`

The web host is a fork-owned browser app at a new path. It starts from upstream's web app page and layout, without accounts, devtools pages, or the MediaPipe driver. `apps/stage-web` stays retired, and a sync still drops upstream's changes to it.

Restoring `apps/stage-web` at its own path was rejected. Every sync would then merge upstream's web app into a copy that the fork had cut down, and the account imports would conflict each time.

The first commit of the app holds a test page only. It loads a Live2D model from a file on the device and shows the frame rate, so the owner can measure a model on the phone before the stage page exists.

### 2. Scope

- Live2D models only, and English only.
- The shared settings pages, unchanged.
- One checked platform: the owner's iPhone, in Safari, opened from the home screen. The check is by hand.
- Only the owner's devices load the app. Other people see a recorded clip.

### 3. The character on the phone

The phone holds a separate copy of the character with its own memory and chat history. Nothing syncs with the desktop.

The owner imports the model by hand from a file on the phone. No built app and no server of the owner stores or serves the model. The dev server is the one exception: its bench hands a model file to a page that holds the bench token, so that a test needs no file on the phone. The bench exists in the dev server only. The phone copy uses smaller textures than the desktop copy, because the original textures do not fit in a phone browser's memory.

### 4. Unasked speech

The web host turns on unasked speech, so reach-outs and spoken touch lines work as on the desktop. Presence uses the desktop's thresholds. A tap or a turn of the user counts as input, and a hidden page counts as away. Reasons that need a foreground app do not occur.

This needs a host id for the web host in the host capability contract, and it widens the glossary's Presence from the desktop to the host.

### 5. Demo mode

Demo mode is a setting. While it is on, the app opens on the character with only the talk button, keeps the screen awake, and stays in portrait.

- One finger touches the character.
- A two-finger tap sends one message that the owner saved in settings, as a normal turn of the user.
- A two-finger long press shows the controls again.

Demo mode does not change the character's decisions or pacing. It adds one line to her situation: she is on the owner's phone and may be meeting someone new. Without that line she addresses every speaker as the owner.

Her memory carries over between demos. The owner clears the chat history in settings for a clean start.

A cue that asked the character mind for an unasked line was rejected. The mind may decline such a request, and a saved message needs no change to the mind.

### 6. Models and network

- The phone sends chat, speech, and transcription requests to one relay on the owner's home network. The relay forwards them to the local model servers, and to one cloud chat service that the owner selects by hand as a fallback.
- The relay requires a shared token. The phone reaches it through the owner's VPN, which connects on demand and routes only home addresses.
- Provider keys stay on the home network and never reach the phone.
- The voice server is outside this repository. The app reaches it through the existing OpenAI-compatible speech provider. The speech request carries no emotion yet.
- When the home network is unreachable, or the machine with the local voice is off, the owner shows a clip.

A phone browser blocks a secure page from calling a plain HTTP model server, so the relay is required even on the home network.

### 7. Left out

Home Assistant, weather, music reaction, the camera, other languages, MMD and VRM models, and a backup voice on a machine without a graphics card.

### 8. The bench

A phone test must not need the owner to move files or read numbers from the screen. The dev server has a bench: a page that stays open on a device connects to it, sends its readings and errors, and runs the measurements that a command line tool on the development machine asks for. The same bench drives a headless browser on the development machine and a desktop Safari, so one command checks a change on each.

An iOS simulator and an Android emulator are left out for now. The simulator needs Xcode and gives the speed of its Mac. The Android emulator runs the browser engine that the headless check already covers.

## Alternatives

- Streaming the desktop app to the phone keeps every desktop feature and sends no model file. It shows a desktop window on a phone screen, and the desktop cannot be used during a demo.
- A page with only the Live2D scene is the smallest build. It has no chat, memory, or voice.
- The native mobile host, `apps/stage-pocket`, needs Android and iOS builds and device validation. The [upstream watch list](../context/upstream-watch.md#pocket-mobile-host) names that as the condition for its return.

## Consequences

- The shared packages have a second consumer that is not Electron. A branch on `isStageTamagotchi()` now needs a correct other arm.
- The web host does not receive upstream's web app fixes. A fix that matters is ported by hand.
- Beat sync, the foreground sensor, screen capture, computer use, the desktop tools, and the desktop stage stay Electron-only.
- A demo depends on the home network, the VPN, and the machine that runs the local models.
- When the stage page and demo mode land, their commits update the glossary, [autonomous behavior](../context/autonomous-behavior.md), and the host capability rules.
