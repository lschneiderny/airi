# @proj-airi/stage-web-host

## Purpose

The web host runs the character in a phone browser. The [web host ADR](../../docs/ai/adr/2026-12-24-web-host-and-demo-mode.md) records its scope.

Today the app holds one test page. The page loads a Live2D model from a ZIP file on the device, plays it with the Natural motion driver, and shows the frame rate. It answers whether a model runs smoothly on a phone before the stage page exists.

## Usage

Start the page from the repository root, then open the printed network address on the phone:

```bash
pnpm -F @proj-airi/stage-web-host dev
```

Choose a model ZIP file on the page, or press "Stock model" for the sample model that the desktop app also downloads. The lines under the controls update every two seconds:

| Reading | Meaning |
| --- | --- |
| `fps` | Frames per second over the last two seconds. While a model draws, these are the frames it was drawn in, which the scene caps at 60; before that, the page's animation frames. |
| `worst frame` | The longest gap between two animation frames of the page in that time. It shows a stall of the page, not a frame the scene's cap skipped. |
| `long frames` | Animation frames of the page that took longer than two 60 Hz frames |
| `core ... ms per update` | Time the Cubism Core takes to deform the model for one frame, and its share of the two seconds |
| `rig` | The model's drawables, vertices, and parameters. The core's time grows with these, not with the texture size. |

The first line shows the viewport size, the pixel ratio, and the largest texture that the device accepts. A model whose textures are larger than that does not load.

The three controls change the motion driver, the render scale, and the shadow, to show which of them costs frames on the device.

A model from a file stays in the page's memory. The page stores no model and sends none to a server.

## The bench

The dev server can drive the test page on any device and collect its readings, so a test needs no file on the phone and no reading by eye.

1. Put model ZIP files in one folder and name it in `.env.qa` at the repository root:

   ```
   AIRI_QA_WEB_HOST_MODELS=/home/user/models/phone
   ```

2. Start the dev server and print the page address:

   ```bash
   pnpm -F @proj-airi/stage-web-host dev
   pnpm -F @proj-airi/stage-web-host bench clients
   ```

   `clients` prints `pagePath`, which ends in the bench token. Open the dev server's address with that path on each device, and keep the page open. Add `&name=<name>` to name a page. A page without the token is the plain test page: the bench does not list it.

3. Run a measurement:

   ```bash
   pnpm -F @proj-airi/stage-web-host bench run --client iphone --model model.zip --seconds 20 --screenshot frame.png
   ```

   With `--headless` in place of `--client`, `run` opens its own page in a headless Chromium on this machine, with a phone-sized viewport and the machine's graphics card, and closes it afterwards. Use it after each change; it needs no device.

   `run` loads the model on that page, waits for it to settle, measures, and prints JSON: the settings used, a summary (median and lowest frame rate, worst frame, long frames, core time per update, rig size), every reading, and the errors the page caught. `--model stock` loads the sample model. `--driver`, `--scale`, and `--shadow` change a setting first. `bench --help` lists the exit codes. A page takes one run at a time and refuses a second one until the first ends. It locks its controls during a run. A run fails when the page reports an error, stops drawing the model, or returns no frame for `--screenshot`.

Every reading and error of every connected page is also appended to `.temp/web-host-bench/readings.jsonl`, with or without a run.

| Variable | Default | Meaning |
| --- | --- | --- |
| `AIRI_QA_WEB_HOST_MODELS` | none | Folder of model ZIP files that the bench hands to a page. It must be outside the repository. |
| `AIRI_QA_WEB_HOST_HOSTS` | none | Comma-separated host names that may reach the dev server through a reverse proxy |

Use a secure page for a phone and for every speed reading from Safari. The model cache, the microphone, and the wake lock need one. Safari also runs a page that is not secure many times slower: with one model on one Mac, Safari 27 took 171 ms per core update on a plain `http://` network address and 2.6 ms on a secure page. A run on a page that is not secure prints a `warning`.

Put the dev server behind a reverse proxy that has a trusted certificate, and name the proxy's host in `AIRI_QA_WEB_HOST_HOSTS`.

Safari on a Mac shows a Safari-only fault without the phone. From the dev machine, open the page there and close it again over SSH:

```bash
ssh mac.example.com "open -g -a Safari 'https://dev.example.com/?bench=<token>&name=mac-safari'"
ssh mac.example.com "osascript -e 'tell application \"Safari\" to close (every tab of every window whose URL contains \"dev.example.com\")'"
```

Safari draws nothing while Lockdown Mode is on. Lockdown Mode turns WebGL off, and every run fails with `WebGL unsupported in this browser`.

The bench is part of the dev server only. It hands a model file only to a page that holds the bench token, and it takes commands only from the machine that runs the dev server, on a loopback address: a request that carries a proxy's forwarding header or names another host is refused. Do not run a reverse proxy on the dev machine itself that rewrites the host name and adds no forwarding header; the bench cannot tell its visitors from a local command.

The dev server answers a request for any file under the repository, from any device that reaches it. The token is therefore kept outside the repository, in `airi-web-host-bench/token` under `$XDG_STATE_HOME` or `~/.local/state`, and the bench hands out no model while the models folder is inside the repository. The readings file holds no secret.

## When to use

- To measure a Live2D model on a phone.
- To choose the texture size of a phone copy of a model.

## When not to use

- To talk to the character. The page has no chat, voice, or memory.
- To check the desktop app. Use `apps/stage-tamagotchi`.
