/**
 * Lines of format 1, written out by hand. They are the evidence that a later change still reads what version 1 wrote,
 * so do not build them with the encoder and do not edit a line after format 1 ships.
 */

export const FIXTURE_SESSION = '0123456789abcdef'

const stationarySettings = '{"id":2,"role":"settings","visible":true,"focused":false,"minimized":false,"maximized":false,"fullscreen":false,"alwaysOnTop":"unavailable","responsive":true,"load":"loaded","size":{"width":960,"height":720},"position":"unavailable","destination":"developers","dialogs":["bug-report"]}'
const mainWindow = '{"id":1,"role":"main","visible":true,"focused":true,"minimized":false,"maximized":false,"fullscreen":false,"alwaysOnTop":true,"responsive":true,"load":"loaded","size":{"width":450,"height":600},"position":{"x":-1200.5,"y":80},"destination":"stage","dialogs":[]}'
const displays = '[{"id":1,"bounds":{"x":0,"y":0,"width":2560,"height":1440},"workArea":{"x":0,"y":0,"width":2560,"height":1400},"scale":1.25},{"id":2,"bounds":{"x":-1920,"y":0,"width":1920,"height":1080},"workArea":"unavailable","scale":"unavailable"}]'

export const HEADER_LINE = '{"format":"airi-window-history","version":1,"type":"header","seq":1,"at":"2026-12-20T10:00:00.000Z","elapsedMs":1000,"session":"0123456789abcdef","segment":1,"startedBy":"recording-enabled","build":{"version":"2026.12.0-nightly.20261228.03b70720d","releaseId":1766916000000,"commit":"03b70720d603b70720d603b70720d603b70720d6","electron":"43.8.13"},"os":"linux","displayBackend":"linux-wayland","stageMode":"window"}'
export const BASELINE_LINE = `{"type":"baseline","seq":2,"at":"2026-12-20T10:00:00.000Z","elapsedMs":1000,"windows":[${mainWindow},${stationarySettings}],"displays":${displays},"externalStage":"stopped"}`

/** One line for each remaining record of B and C, in the order that a session could write them. */
export const HISTORY_LINES = [
  '{"type":"window-created","seq":3,"at":"2026-12-20T10:00:01.000Z","elapsedMs":2000,"window":{"id":3,"role":"floating-chat","visible":false,"focused":false,"minimized":false,"maximized":false,"fullscreen":false,"alwaysOnTop":true,"responsive":true,"load":"loading","size":{"width":420,"height":640},"position":"unavailable","destination":"unavailable","dialogs":"unavailable"}}',
  '{"type":"window-loaded","seq":4,"at":"2026-12-20T10:00:02.000Z","elapsedMs":3000,"window":{"id":3,"role":"floating-chat"},"outcome":"failed"}',
  '{"type":"window-changed","seq":5,"at":"2026-12-20T10:00:03.000Z","elapsedMs":4000,"window":{"id":3,"role":"floating-chat"},"change":"blurred"}',
  '{"type":"window-crashed","seq":6,"at":"2026-12-20T10:00:04.000Z","elapsedMs":5000,"window":{"id":3,"role":"floating-chat"},"reason":"oom"}',
  '{"type":"operation-requested","seq":7,"at":"2026-12-20T10:00:05.000Z","elapsedMs":6000,"operation":1,"action":"display-hand-off","window":{"id":1,"role":"main"},"target":{"property":"display","display":2}}',
  '{"type":"operation-finished","seq":8,"at":"2026-12-20T10:00:06.000Z","elapsedMs":7000,"operation":1,"action":"display-hand-off","window":{"id":1,"role":"main"},"outcome":"timed-out","durationMs":1000,"observed":"unavailable"}',
  '{"type":"geometry-changed","seq":9,"at":"2026-12-20T10:00:07.000Z","elapsedMs":8000,"window":{"id":1,"role":"main"},"cause":"drag","from":{"size":{"width":450,"height":600},"position":{"x":-1200.5,"y":80}},"to":{"size":{"width":450,"height":600},"position":{"x":40,"y":80}},"endedBy":"quiet","outcome":"succeeded","durationMs":640,"operation":null}',
  '{"type":"displays-changed","seq":10,"at":"2026-12-20T10:00:08.000Z","elapsedMs":9000,"displays":"unavailable"}',
  '{"type":"external-stage-changed","seq":11,"at":"2026-12-20T10:00:09.000Z","elapsedMs":10000,"state":"running"}',
  '{"type":"gap","seq":15,"at":"2026-12-20T10:00:10.000Z","elapsedMs":11000,"reason":"queue-full","dropped":3,"from":{"at":"2026-12-20T10:00:09.100Z","elapsedMs":10100},"to":{"at":"2026-12-20T10:00:09.900Z","elapsedMs":10900}}',
  '{"type":"recording-stopped","seq":16,"at":"2026-12-20T10:00:11.000Z","elapsedMs":12000,"reason":"disabled"}',
]

/** Records that only later releases write. The first reader must already understand them. */
export const LATER_LINES = [
  '{"type":"navigation","seq":3,"at":"2026-12-20T10:00:01.000Z","elapsedMs":2000,"window":{"id":2,"role":"settings"},"destination":"developers","outcome":"succeeded"}',
  '{"type":"dialog","seq":4,"at":"2026-12-20T10:00:02.000Z","elapsedMs":3000,"window":{"id":2,"role":"settings"},"dialog":"unsaved-changes","change":"opened"}',
  '{"type":"action","seq":5,"at":"2026-12-20T10:00:03.000Z","elapsedMs":4000,"window":null,"action":"show-floating-chat","outcome":"superseded","durationMs":120,"operation":4}',
  '{"type":"window-created","seq":6,"at":"2026-12-20T10:00:04.000Z","elapsedMs":5000,"window":{"id":9,"role":"capture-preview","visible":true,"focused":true,"minimized":"unavailable","maximized":false,"fullscreen":false,"alwaysOnTop":false,"responsive":true,"load":"loaded","size":"unavailable","position":"unavailable","destination":"unavailable","dialogs":"unavailable"}}',
  `{"type":"marker","seq":7,"at":"2026-12-20T10:00:05.000Z","elapsedMs":6000,"source":"tray","windows":[${mainWindow}],"displays":${displays},"externalStage":"unavailable"}`,
]

/** The whole file that a marker leaves while recording is off. */
export const MARKER_SEGMENT_LINES = [
  HEADER_LINE.replace('"recording-enabled"', '"marker"').replace('"segment":1', '"segment":2').replace('"seq":1,', '"seq":20,'),
  `{"type":"marker","seq":21,"at":"2026-12-20T10:00:00.000Z","elapsedMs":1000,"source":"developers","windows":[${mainWindow},${stationarySettings}],"displays":${displays},"externalStage":"stopped"}`,
]
