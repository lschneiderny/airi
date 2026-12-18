/* global workspace, callDBus */

// KWin does not invoke the reply callback on a D-Bus error. Leaving inFlight
// set makes a dead receiver quiescent without a timer or repeated failed calls.
(() => {
  let inFlight = false
  let sent = null
  let latest = null

  function send() {
    if (inFlight || !latest || latest === sent)
      return
    sent = latest
    inFlight = true
    callDBus('__AIRI_BUS_NAME__', '/bridge', 'ai.moeru.airi.LinuxDesktop1', 'Cursor', JSON.stringify(sent), () => {
      inFlight = false
      send()
    })
  }

  function changed() {
    const position = workspace.cursorPos
    // Stamped when read, so a reading still queued behind a call cannot pass for a later one.
    latest = { x: position.x, y: position.y, at: Date.now() }
    send()
  }

  workspace.cursorPosChanged.connect(changed)
  changed()
})()
