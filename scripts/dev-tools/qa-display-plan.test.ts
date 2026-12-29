import { describe, expect, it } from 'vitest'

import { clientEnv, freeX11Display, isQaDisplayRunScope, kglobalShortcutsSeed, locateGlobalAccelDaemon, missingBinaryMessage, parseAudioPids, parseQaDisplayArgs, parseSessionEnv, parseSystemBusPid, pointerCommand, qaDisplayDownPlan, qaDisplayGuard, qaDisplayHostPlan, qaDisplayPaths, qaDisplayReuseConflict, qaDisplayRunArgs, qaDisplayRunScopeStopArgs, qaDisplayRunScopeUnit, qaDisplayRunSignalArgs, qaDisplaySessionRefusal, qaDisplayUnitArgs, qaDisplayUnitState, qaDisplayUpPlan, requiredBinaries, sessionBusConfig, sessionMountTargets, sessionProcessRunning, shellExports, swayConfig, swayProbeScript, systemBusConfig, takeAllowHostSession, wireplumberNoDevicesConf } from './qa-display-plan'

describe('qa display arguments', () => {
  it('defaults to a 1920x1080 headless session named qa without portals or audio', () => {
    expect(parseQaDisplayArgs(['up'])).toEqual({ command: 'up', name: 'qa', width: 1920, height: 1080, outputs: 1, windowed: false, portals: false, noActivation: false, audio: 'none', argv: [] })
  })

  it.each([
    [['up', '--private-audio'], 'private'],
    [['run', '--private-audio', '--portals', '--', 'x'], 'private'],
    [['up', '--host-audio'], 'host'],
    [['up', '--compositor', 'sway', '--private-audio'], 'private'],
    [['up', '--private-audio', '--private-audio'], 'private'],
  ] as const)('reads %j as %s audio', (argv, audio) => {
    expect(parseQaDisplayArgs(argv)).toMatchObject({ audio })
  })

  it.each([
    [['up', '--private-audio', '--host-audio']],
    [['run', '--host-audio', '--private-audio', '--', 'x']],
  ])('rejects private and host audio together: %j', (argv) => {
    expect(parseQaDisplayArgs(argv)).toEqual({ error: '--private-audio and --host-audio cannot be combined' })
  })

  it('reads name, size, windowed, and the command after --', () => {
    expect(parseQaDisplayArgs(['run', '--name', 'agent-2', '--size', '2560x1440', '--windowed', '--', 'pnpm', 'qa:stage', '--', '--x'])).toEqual({
      command: 'run',
      name: 'agent-2',
      width: 2560,
      height: 1440,
      outputs: 1,
      windowed: true,
      portals: false,
      noActivation: false,
      audio: 'none',
      argv: ['pnpm', 'qa:stage', '--', '--x'],
    })
  })

  it('reads the number of outputs, from 1 to 4, for kwin only', () => {
    expect(parseQaDisplayArgs(['up', '--outputs', '2'])).toMatchObject({ outputs: 2 })
    expect(parseQaDisplayArgs(['up', '--outputs', '5'])).toEqual({ error: '--outputs must be a number from 1 to 4' })
    expect(parseQaDisplayArgs(['up', '--outputs'])).toEqual({ error: '--outputs needs a value' })
    expect(parseQaDisplayArgs(['up', '--compositor', 'sway', '--outputs', '2'])).toEqual({ error: '--outputs needs the kwin compositor' })
  })

  it('reads the compositor and portals', () => {
    expect(parseQaDisplayArgs(['up', '--compositor', 'x11'])).toMatchObject({ compositor: 'x11', portals: false })
    expect(parseQaDisplayArgs(['up', '--compositor', 'sway'])).toMatchObject({ compositor: 'sway' })
    expect(parseQaDisplayArgs(['up', '--portals'])).toMatchObject({ portals: true })
    expect(parseQaDisplayArgs(['up', '--portals'])).not.toHaveProperty('compositor')
    expect(parseQaDisplayArgs(['up', '--compositor', 'kwin', '--portals'])).toMatchObject({ compositor: 'kwin', portals: true })
  })

  it('takes --no-activation for up and run, without portals', () => {
    expect(parseQaDisplayArgs(['up', '--no-activation'])).toMatchObject({ noActivation: true, portals: false })
    expect(parseQaDisplayArgs(['run', '--no-activation', '--private-audio', '--', 'x'])).toMatchObject({ noActivation: true, audio: 'private' })
    expect(parseQaDisplayArgs(['run', '--', 'x', '--no-activation'])).toMatchObject({ noActivation: false, argv: ['x', '--no-activation'] })
    expect(parseQaDisplayArgs(['up', '--no-activation', '--portals'])).toEqual({ error: '--portals and --no-activation cannot be combined' })
    expect(parseQaDisplayArgs(['run', '--portals', '--no-activation', '--', 'x'])).toEqual({ error: '--portals and --no-activation cannot be combined' })
    expect(parseQaDisplayArgs(['status', '--no-activation'])).toEqual({ error: '--no-activation is only valid with up and run' })
  })

  it('rejects an unknown compositor and portals or windowed outside kwin', () => {
    expect(parseQaDisplayArgs(['up', '--compositor', 'gnome'])).toEqual({ error: '--compositor must be one of kwin, x11, sway' })
    expect(parseQaDisplayArgs(['up', '--compositor'])).toEqual({ error: '--compositor needs a value' })
    expect(parseQaDisplayArgs(['up', '--compositor', 'x11', '--portals'])).toEqual({ error: '--portals needs the kwin compositor' })
    expect(parseQaDisplayArgs(['up', '--portals', '--compositor', 'sway'])).toEqual({ error: '--portals needs the kwin compositor' })
    expect(parseQaDisplayArgs(['up', '--compositor', 'sway', '--windowed'])).toEqual({ error: '--windowed needs the kwin compositor' })
  })

  it('takes one png path for shot', () => {
    expect(parseQaDisplayArgs(['shot', 'out/a.png'])).toMatchObject({ command: 'shot', file: 'out/a.png' })
    expect(parseQaDisplayArgs(['shot'])).toEqual({ error: 'shot needs exactly one output path ending in .png' })
    expect(parseQaDisplayArgs(['shot', 'a.jpg'])).toEqual({ error: 'shot needs exactly one output path ending in .png' })
  })

  it('takes two integer coordinates for pointer', () => {
    expect(parseQaDisplayArgs(['pointer', '100', '200', '--name', 'p'])).toMatchObject({ command: 'pointer', name: 'p', point: { x: 100, y: 200 } })
    const error = { error: 'pointer needs two non-negative integer coordinates: pointer <x> <y>' }
    expect(parseQaDisplayArgs(['pointer', '100'])).toEqual(error)
    expect(parseQaDisplayArgs(['pointer', '1.5', '2'])).toEqual(error)
    expect(parseQaDisplayArgs(['pointer', '-1', '2'])).toEqual(error)
  })

  it('rejects unsafe names, bad sizes, unknown input, and misplaced --', () => {
    expect(parseQaDisplayArgs([])).toEqual({ error: 'missing command' })
    expect(parseQaDisplayArgs(['start'])).toEqual({ error: 'unknown command "start"' })
    expect(parseQaDisplayArgs(['up', '--name', '../x'])).toHaveProperty('error')
    expect(parseQaDisplayArgs(['up', '--name'])).toEqual({ error: '--name needs a value' })
    expect(parseQaDisplayArgs(['up', '--size', '1920'])).toEqual({ error: '--size must look like 1920x1080' })
    expect(parseQaDisplayArgs(['up', '--fast'])).toEqual({ error: 'unknown flag "--fast"' })
    expect(parseQaDisplayArgs(['up', 'extra'])).toEqual({ error: 'unexpected argument "extra"' })
    expect(parseQaDisplayArgs(['run'])).toEqual({ error: 'run needs a command after --' })
    expect(parseQaDisplayArgs(['up', '--', 'x'])).toEqual({ error: '-- is only valid with run' })
  })
})

describe('qa display unit', () => {
  const paths = qaDisplayPaths('qa', '/run/user/1000')
  const kwin = { width: 1920, height: 1080, windowed: false, compositor: 'kwin', portals: false, audio: 'none' } as const
  const host = { runtimeDir: '/run/user/1000', waylandDisplay: 'wayland-1' }

  it('names the unit, socket, and runtime files after the session', () => {
    expect(paths).toEqual({
      unit: 'airi-qa-display-qa.service',
      socket: 'wayland-airi-qa-qa',
      dir: '/run/user/1000/airi-qa-display/qa',
      bus: '/run/user/1000/airi-qa-display/qa/bus',
      envFile: '/run/user/1000/airi-qa-display/qa/env',
      errorFile: '/run/user/1000/airi-qa-display/qa/error',
      runtime: '/run/user/1000/airi-qa-display/qa/runtime',
      data: '/run/user/1000/airi-qa-display/qa/data',
      config: '/run/user/1000/airi-qa-display/qa/config',
      swayConfig: '/run/user/1000/airi-qa-display/qa/sway.conf',
      swayProbe: '/run/user/1000/airi-qa-display/qa/sway-probe.sh',
      audioPids: '/run/user/1000/airi-qa-display/qa/audio.pids',
      wireplumberConf: '/run/user/1000/airi-qa-display/qa/config/wireplumber/wireplumber.conf.d/90-airi-qa-no-devices.conf',
      systemBusConf: '/run/user/1000/airi-qa-display/qa/system-bus.conf',
      systemBusSocket: '/run/user/1000/airi-qa-display/qa/runtime/system_bus_socket',
      systemBusPid: '/run/user/1000/airi-qa-display/qa/system-bus.pid',
      sessionBusConf: '/run/user/1000/airi-qa-display/qa/session-bus.conf',
      noActivationRecord: '/run/user/1000/airi-qa-display/qa/no-activation',
    })
  })

  it('starts a private bus and a virtual KWin that writes the env file once ready', () => {
    const args = qaDisplayUnitArgs(kwin, paths, host)
    expect(args.slice(0, 10)).toEqual(['--user', '--unit=airi-qa-display-qa.service', '--collect', '--quiet', '--property=KillMode=control-group', '--setenv=AIRI_QA_DIR=/run/user/1000/airi-qa-display/qa', '--setenv=AIRI_QA_COMPOSITOR=kwin', '--setenv=AIRI_QA_PORTALS=0', '--setenv=AIRI_QA_AUDIO=none', '--setenv=AIRI_QA_HOST_RUNTIME_DIR=/run/user/1000'])
    expect(args.slice(10, 12)).toEqual(['/bin/sh', '-c'])
    const script = args[12]
    expect(script).toContain('dbus-daemon --session --fork --address="unix:path=$AIRI_QA_DIR/bus"')
    expect(script).toContain('exec kwin_wayland --virtual --xwayland --socket wayland-airi-qa-qa --width 1920 --height 1080 --no-lockscreen --no-global-shortcuts --no-kactivities')
    expect(script).toContain('mv "$AIRI_QA_DIR/env.tmp" "$AIRI_QA_DIR/env"')
    expect(script).not.toContain('portal')
  })

  it('gives KWin more than one output and records the count for the session', () => {
    const args = qaDisplayUnitArgs({ ...kwin, outputs: 2 }, paths, host)

    expect(args).toContain('--setenv=AIRI_QA_OUTPUTS=2')
    expect(args.at(-1)).toContain('--width 1920 --height 1080 --output-count 2 --no-lockscreen')
  })

  it.each([
    ['kwin', kwin, 'KDE', 'wayland'],
    ['kwin with portals', { ...kwin, portals: true }, 'KDE', 'wayland'],
    ['x11', { ...kwin, compositor: 'x11', x11Display: 90 }, 'Openbox', 'x11'],
    ['sway', { ...kwin, compositor: 'sway' }, 'sway', 'wayland'],
  ] as const)('%s drops host display and audio keys and exports the private XDG homes before the bus starts', (_, options, desktop, type) => {
    const script = qaDisplayUnitArgs(options, paths, host).at(-1)!
    const steps = script.split(' && ')
    const bus = steps.findIndex(step => step.startsWith('dbus-daemon '))
    expect(steps[0]).toBe('unset WAYLAND_DISPLAY DISPLAY XAUTHORITY SWAYSOCK HYPRLAND_INSTANCE_SIGNATURE KDE_FULL_SESSION KDE_SESSION_VERSION PULSE_SERVER PIPEWIRE_REMOTE PIPEWIRE_RUNTIME_DIR')
    expect(steps[1]).toBe(`export XDG_RUNTIME_DIR="$AIRI_QA_DIR/runtime" XDG_DATA_HOME="$AIRI_QA_DIR/data" XDG_CONFIG_HOME="$AIRI_QA_DIR/config" XDG_CURRENT_DESKTOP=${desktop} XDG_SESSION_TYPE=${type}`)
    expect(bus).toBe(2)
    expect(steps.slice(bus).some(step => /XDG_(?:RUNTIME_DIR|DATA_HOME|CONFIG_HOME)=/.test(step))).toBe(false)
  })

  it.each([
    ['kwin', kwin, 'exec kwin_wayland'],
    ['kwin with private audio', { ...kwin, audio: 'private' }, 'XDG_STATE_HOME="$AIRI_QA_DIR/state" pipewire >'],
    ['x11', { ...kwin, compositor: 'x11', x11Display: 90 }, 'Xvfb :90'],
    ['sway', { ...kwin, compositor: 'sway' }, 'sway -c'],
  ] as const)('%s starts a private system bus from the generated config and exports it before the session bus and %s', (_, options, next) => {
    const steps = qaDisplayUnitArgs(options, paths, host).at(-1)!.split(' && ')
    const at = (needle: string) => steps.findIndex(step => step.includes(needle))
    const order = [
      at('export XDG_RUNTIME_DIR="$AIRI_QA_DIR/runtime"'),
      steps.indexOf('dbus-daemon --config-file="$AIRI_QA_DIR/system-bus.conf" --fork --print-pid >"$AIRI_QA_DIR/system-bus.pid"'),
      steps.indexOf('export DBUS_SYSTEM_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/system_bus_socket"'),
      at('dbus-daemon --session'),
      at('export DBUS_SESSION_BUS_ADDRESS'),
      at('UpdateActivationEnvironment a{ss} 1 DBUS_SYSTEM_BUS_ADDRESS'),
      at(next),
    ]
    expect(order.every(index => index >= 0)).toBe(true)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(steps.filter(step => step.startsWith('export DBUS_SYSTEM_BUS_ADDRESS'))).toHaveLength(1)
    expect(steps.join(' && ')).not.toContain('/run/dbus/system_bus_socket')
  })

  it('writes a system bus config that listens only inside the private runtime directory and activates nothing', () => {
    const config = systemBusConfig(paths.systemBusSocket)
    expect(config).toContain('<type>system</type>')
    expect(config.match(/<listen>[^<]*<\/listen>/g)).toEqual(['<listen>unix:path=/run/user/1000/airi-qa-display/qa/runtime/system_bus_socket</listen>'])
    expect(config).toContain('<allow own="*"/>')
    for (const tag of ['<servicedir', '<standard_system_servicedirs', '<includedir', '<include>', '<user>', '<pidfile>', '<syslog'])
      expect(config).not.toContain(tag)
  })

  it('writes a session bus config at the private address that has no way to start a service', () => {
    const config = sessionBusConfig(paths.bus)
    expect(config).toContain('<type>session</type>')
    expect(config.match(/<listen>[^<]*<\/listen>/g)).toEqual(['<listen>unix:path=/run/user/1000/airi-qa-display/qa/bus</listen>'])
    expect(config).toContain('<allow own="*"/>')
    expect(config).toContain('<allow send_destination="*" eavesdrop="true"/>')
    expect(config).toContain('<allow eavesdrop="true"/>')
    expect(config).not.toMatch(/servicedir|servicehelper|<include|<deny/)
  })

  it('starts only the generated session bus without activation, then records the mode', () => {
    const script = qaDisplayUnitArgs({ ...kwin, noActivation: true }, paths, host).at(-1)!
    const steps = script.split(' && ')
    const start = steps.indexOf('dbus-daemon --config-file="$AIRI_QA_DIR/session-bus.conf" --fork >/dev/null')
    expect(start).toBeGreaterThan(0)
    expect(steps[start + 1]).toBe(': > "$AIRI_QA_DIR/no-activation"')
    expect(script).not.toContain('dbus-daemon --session')
    expect(qaDisplayUnitArgs(kwin, paths, host).at(-1)).not.toContain('no-activation')
  })

  it.each([
    ['one pid', '4242\n', 4242],
    ['one pid without a newline', '4242', 4242],
    ['an empty file', '', null],
    ['two pids', '4242\n4243\n', null],
    ['garbage', 'dbus-daemon 4242\n', null],
  ] as const)('reads the system bus pid file with %s', (_, text, pid) => {
    expect(parseSystemBusPid(text)).toBe(pid)
  })

  describe('audio', () => {
    const hostLink = 'for s in pipewire-0 pipewire-0-manager pulse/native; do if [ -S "$AIRI_QA_HOST_RUNTIME_DIR/$s" ]; then mkdir -p "$(dirname "$XDG_RUNTIME_DIR/$s")"; ln -sf "$AIRI_QA_HOST_RUNTIME_DIR/$s" "$XDG_RUNTIME_DIR/$s"; fi; done'
    const compositorStart = { kwin: 'exec kwin_wayland', x11: 'Xvfb :90', sway: 'sway -c' } as const

    it.each([
      ['kwin', 'none', false, false],
      ['kwin', 'private', false, true],
      ['kwin', 'host', true, false],
      ['x11', 'none', false, false],
      ['x11', 'private', false, true],
      ['x11', 'host', true, false],
      ['sway', 'none', false, false],
      ['sway', 'private', false, true],
      ['sway', 'host', true, false],
    ] as const)('%s with %s audio: links host sockets %s, starts a private stack %s', (compositor, audio, links, stack) => {
      const args = qaDisplayUnitArgs({ ...kwin, compositor, audio, x11Display: 90 }, paths, host)
      const steps = args.at(-1)!.split(' && ')
      expect(args).toContain(`--setenv=AIRI_QA_AUDIO=${audio}`)
      expect(steps.includes(hostLink)).toBe(links)
      expect(steps.some(step => step.includes('AIRI_QA_HOST_RUNTIME_DIR/$s'))).toBe(links)
      expect(steps.some(step => /\bpipewire\b/.test(step) && !step.startsWith('unset ') && step !== hostLink)).toBe(stack)
      if (links)
        expect(steps.indexOf(hostLink)).toBe(2)
    })

    it.each(['kwin', 'x11', 'sway'] as const)('%s starts the private stack after the bus and before the compositor, waiting for each step', (compositor) => {
      const steps = qaDisplayUnitArgs({ ...kwin, compositor, audio: 'private', portals: compositor === 'kwin', x11Display: 90 }, paths, host).at(-1)!.split(' && ')
      const at = (needle: string) => steps.findIndex(step => step.includes(needle))
      const order = [
        at('dbus-daemon --session'),
        at('export DBUS_SESSION_BUS_ADDRESS'),
        at('XDG_STATE_HOME="$AIRI_QA_DIR/state" pipewire >"$AIRI_QA_DIR/pipewire.log"'),
        at('[ -S "$XDG_RUNTIME_DIR/pipewire-0" ]'),
        at('XDG_STATE_HOME="$AIRI_QA_DIR/state" wireplumber >'),
        at('XDG_STATE_HOME="$AIRI_QA_DIR/state" pipewire-pulse >'),
        at('[ -S "$XDG_RUNTIME_DIR/pulse/native" ]'),
        at('load-module module-null-sink sink_name=airi_qa'),
        at('set-default-sink airi_qa'),
        at(compositorStart[compositor]),
      ]
      expect(order.every(index => index >= 0)).toBe(true)
      expect(order).toEqual([...order].sort((a, b) => a - b))
      if (compositor === 'kwin')
        expect(steps.findIndex(step => step.includes('xdg-desktop-portal'))).toBeGreaterThan(order.at(-2)!)
    })

    it('records each audio pid, pins pactl to the private socket, and bounds every wait', () => {
      const steps = qaDisplayUnitArgs({ ...kwin, audio: 'private' }, paths, host).at(-1)!.split(' && ')
      expect(steps.filter(step => step.includes('"$AIRI_QA_DIR/audio.pids"')).map(step => /echo "([\w-]+) \$!" (>>?)/.exec(step)?.slice(1))).toEqual([['pipewire', '>'], ['wireplumber', '>>'], ['pipewire-pulse', '>>']])
      const pactl = steps.filter(step => step.includes('pactl'))
      expect(pactl.length).toBeGreaterThan(0)
      for (const step of pactl)
        expect(step.match(/pactl/g)!.length).toBe(step.match(/PULSE_SERVER="unix:\$XDG_RUNTIME_DIR\/pulse\/native" timeout 3 pactl/g)!.length)
      const waits = [...steps.join(' && ').matchAll(/-ge (\d+) \]; then echo "([^"]+)" > "\$AIRI_QA_DIR\/error"; exit 1/g)].map(match => [match[1], match[2]])
      expect(waits).toEqual([
        ['50', 'the private pipewire did not open its socket within 5 seconds'],
        ['50', 'the private pipewire-pulse did not answer within 5 seconds'],
        ['100', 'WirePlumber did not make airi_qa the default sink within 10 seconds'],
      ])
    })
  })

  it('hands the compositor sockets to the private bus activation environment before publishing the env file', () => {
    const kwinScript = qaDisplayUnitArgs(kwin, paths, host).at(-1)!
    expect(kwinScript).toContain('UpdateActivationEnvironment a{ss} 2 WAYLAND_DISPLAY')
    expect(kwinScript.indexOf('UpdateActivationEnvironment')).toBeLessThan(kwinScript.indexOf('env.tmp'))
    expect(qaDisplayUnitArgs({ ...kwin, compositor: 'x11', x11Display: 90 }, paths, host).at(-1)).toContain('UpdateActivationEnvironment a{ss} 1 DISPLAY')
    const probe = swayProbeScript()
    expect(probe).toContain('UpdateActivationEnvironment a{ss} 3 WAYLAND_DISPLAY')
    expect(probe.indexOf('UpdateActivationEnvironment')).toBeLessThan(probe.indexOf('env.tmp'))
  })

  it('opens a window on the host compositor in windowed mode', () => {
    const args = qaDisplayUnitArgs({ ...kwin, width: 1280, height: 720, windowed: true }, paths, host)
    expect(args.at(-1)).toContain('kwin_wayland --wayland-display /run/user/1000/wayland-1 --xwayland')
    expect(args.at(-1)).not.toContain('--virtual')
  })

  it('starts the portals and global shortcuts after KWin, with a private config home and a bounded wait', () => {
    const args = qaDisplayUnitArgs({ ...kwin, portals: true }, paths, host)
    const script = args.at(-1)!
    expect(args).toContain('--setenv=AIRI_QA_PORTALS=1')
    expect(script).toContain('--no-lockscreen --no-kactivities')
    expect(script).not.toContain('--no-global-shortcuts')
    expect(script).toContain('/usr/libexec/xdg-desktop-portal-kde &')
    expect(script).toContain('/usr/libexec/xdg-desktop-portal &')
    expect(script).toContain('org.freedesktop.portal.GlobalShortcuts version')
    expect(script).toContain('busctl --user --timeout=2 status org.kde.kglobalaccel')
    expect(script).toContain('-ge 150')
    expect(script).not.toContain('kglobalacceld')
    expect(qaDisplayUnitArgs({ ...kwin, portals: true, globalAccelExecutable: '/usr/libexec/kglobalacceld' }, paths, host).at(-1)).toContain('/usr/libexec/kglobalacceld &')
  })

  it('runs Xvfb and openbox on a free display for x11', () => {
    const args = qaDisplayUnitArgs({ width: 1280, height: 720, windowed: false, compositor: 'x11', portals: false, audio: 'none', x11Display: 91 }, paths, host)
    const script = args.at(-1)!
    expect(args).toContain('--setenv=AIRI_QA_COMPOSITOR=x11')
    expect(script).toContain('export DISPLAY=:91')
    expect(script).toContain('Xvfb :91 -screen 0 1280x720x24 -nolisten tcp &')
    expect(script).toContain('[ -S /tmp/.X11-unix/X91 ]')
    expect(script).toContain('exec openbox --startup')
    expect(script).not.toContain('kwin')
  })

  it('runs headless sway with a generated config and probes through swaymsg', () => {
    const script = qaDisplayUnitArgs({ width: 1280, height: 720, windowed: false, compositor: 'sway', portals: false, audio: 'none' }, paths, host).at(-1)!
    expect(script).toContain('export WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1')
    expect(script).toContain('sway -c "$AIRI_QA_DIR/sway.conf" &')
    expect(script).toContain('sock="$XDG_RUNTIME_DIR/sway-ipc.$(id -u).$pid.sock"')
    expect(script).toContain('SWAYSOCK="$sock" swaymsg exec \'sh "$AIRI_QA_DIR/sway-probe.sh"\'')
    expect(swayConfig(1280, 720)).toBe('output * resolution 1280x720\n')
  })

  it('picks the first X display from 90 without a socket or lock', () => {
    expect(freeX11Display(new Set([0, 1]))).toBe(90)
    expect(freeX11Display(new Set([90, 91, 93]))).toBe(92)
  })

  it('finds only the mounts under the session directory, deepest first', () => {
    const mountinfo = [
      '891 946 0:91 / /run/user/1000/doc rw,nosuid,nodev,relatime shared:693 - fuse.portal portal rw,user_id=1000,group_id=1000',
      '1151 946 0:107 / /run/user/1000/gvfs rw,nosuid,nodev - fuse.gvfsd-fuse gvfsd-fuse rw',
      '1200 946 0:120 / /run/user/1000/airi-qa-display/qa/runtime/doc rw - fuse.portal portal rw',
      '1201 946 0:121 / /run/user/1000/airi-qa-display/qa/runtime/gvfs rw - fuse.gvfsd-fuse gvfsd-fuse rw',
      '1202 946 0:122 / /run/user/1000/airi-qa-display/qa/runtime/doc/by-app rw - fuse.portal portal rw',
      '1203 946 0:123 / /run/user/1000/airi-qa-display/qa-2/runtime/doc rw - fuse.portal portal rw',
      '1204 946 0:124 / /run/user/1000/airi-qa-display/qa/runtime/a\\040b rw - fuse x rw',
    ].join('\n')
    expect(sessionMountTargets(mountinfo, '/run/user/1000/airi-qa-display/qa')).toEqual([
      '/run/user/1000/airi-qa-display/qa/runtime/doc/by-app',
      '/run/user/1000/airi-qa-display/qa/runtime/gvfs',
      '/run/user/1000/airi-qa-display/qa/runtime/doc',
      '/run/user/1000/airi-qa-display/qa/runtime/a b',
    ])
  })
})

describe('qa display binaries', () => {
  const stack = ['pipewire', 'wireplumber', 'pipewire-pulse', 'pactl', 'timeout']

  it.each([
    ['kwin', false, 'none', ['kwin_wayland', 'Xwayland', 'dbus-daemon']],
    ['kwin', true, 'none', ['kwin_wayland', 'Xwayland', 'dbus-daemon', '/usr/libexec/xdg-desktop-portal', '/usr/libexec/xdg-desktop-portal-kde', 'busctl']],
    ['kwin', false, 'host', ['kwin_wayland', 'Xwayland', 'dbus-daemon']],
    ['kwin', true, 'private', ['kwin_wayland', 'Xwayland', 'dbus-daemon', '/usr/libexec/xdg-desktop-portal', '/usr/libexec/xdg-desktop-portal-kde', 'busctl', ...stack]],
    ['x11', false, 'none', ['Xvfb', 'openbox', 'dbus-daemon']],
    ['x11', false, 'private', ['Xvfb', 'openbox', 'dbus-daemon', ...stack]],
    ['sway', false, 'none', ['sway', 'swaymsg', 'dbus-daemon']],
  ] as const)('%s (portals %s, %s audio) needs %j', (compositor, portals, audio, binaries) => {
    expect(requiredBinaries(compositor, portals, audio).map(entry => entry.binary)).toEqual(binaries)
  })

  it('names the first missing binary and its package', () => {
    expect(missingBinaryMessage(requiredBinaries('x11', false, 'none'), binary => binary !== 'Xvfb')).toBe('qa-display: Xvfb not installed (run: sudo dnf install xorg-x11-server-Xvfb)')
    expect(missingBinaryMessage(requiredBinaries('sway', false, 'none'), binary => binary !== 'swaymsg')).toBe('qa-display: swaymsg not installed (run: sudo dnf install sway)')
    expect(missingBinaryMessage(requiredBinaries('kwin', true, 'none'), binary => !binary.endsWith('-kde'))).toBe('qa-display: /usr/libexec/xdg-desktop-portal-kde not installed (run: sudo dnf install xdg-desktop-portal-kde)')
    expect(missingBinaryMessage(requiredBinaries('kwin', false, 'private'), binary => binary !== 'pipewire-pulse')).toBe('qa-display: pipewire-pulse not installed (run: sudo dnf install pipewire-pulseaudio)')
    expect(missingBinaryMessage(requiredBinaries('kwin', false, 'private'), binary => binary !== 'pactl')).toBe('qa-display: pactl not installed (run: sudo dnf install pulseaudio-utils)')
    expect(missingBinaryMessage(requiredBinaries('kwin', false, 'none'), () => true)).toBeNull()
  })

  it('disables every WirePlumber device monitor for a private stack', () => {
    expect(wireplumberNoDevicesConf()).toBe('wireplumber.profiles = {\n  main = {\n    monitor.alsa = disabled\n    monitor.alsa-midi = disabled\n    monitor.bluez = disabled\n    monitor.bluez.midi = disabled\n    monitor.v4l2 = disabled\n    monitor.libcamera = disabled\n  }\n}\n')
  })

  it('reads the audio pid file and skips malformed lines', () => {
    expect(parseAudioPids('pipewire 101\nwireplumber 102\n\ngarbage\npipewire-pulse 103\nx -1\n')).toEqual([
      { name: 'pipewire', pid: 101 },
      { name: 'wireplumber', pid: 102 },
      { name: 'pipewire-pulse', pid: 103 },
    ])
    expect(parseAudioPids('')).toEqual([])
  })

  it.each([
    ['a sleeping wireplumber', 'wireplumber', '101 (wireplumber) S 1 2 3', true],
    ['a running pipewire-pulse', 'pipewire-pulse', '103 (pipewire-pulse) R 1 2 3', true],
    ['a zombie the compositor never reaped', 'wireplumber', '101 (wireplumber) Z 1 2 3', false],
    ['a dead task', 'pipewire', '101 (pipewire) X 1 2 3', false],
    ['a pid reused by another command', 'pipewire', '101 (bash) S 1 2 3', false],
    ['a pid without /proc entry', 'pipewire', null, false],
    ['a running private system bus', 'dbus-daemon', '4242 (dbus-daemon) S 3168 2 3', true],
    ['a crashed private system bus left as a zombie', 'dbus-daemon', '4242 (dbus-daemon) Z 3168 2 3', false],
  ] as const)('counts %s as running: %s', (_, name, stat, running) => {
    expect(sessionProcessRunning(name, stat)).toBe(running)
  })

  it('finds the global accelerator as a KWin plugin or a standalone executable', () => {
    expect(locateGlobalAccelDaemon('/usr/lib/.build-id/4c\n/usr/lib64/libKGlobalAccelD.so.0\n/usr/lib64/libKGlobalAccelD.so.6.8.2\n/usr/lib64/libKF6GlobalAccel.so.6\n')).toEqual({ kind: 'kwin-plugin', path: '/usr/lib64/libKGlobalAccelD.so.0' })
    expect(locateGlobalAccelDaemon('/usr/bin/kglobalacceld\n/usr/lib64/libKGlobalAccelD.so.0\n')).toEqual({ kind: 'executable', path: '/usr/bin/kglobalacceld' })
    expect(locateGlobalAccelDaemon('package kglobalacceld is not installed\n')).toBeNull()
  })

  it('seeds the push-to-talk trigger in the app group', () => {
    expect(kglobalShortcutsSeed()).toBe('[ai.moeru.airi.dev]\n_k_friendly_name=AIRI\nvoice-push-to-talk=Ctrl+Shift+Space,Ctrl+Shift+Space,Push to Talk\n')
  })
})

describe('qa display session environment', () => {
  const bus = 'unix:path=/run/user/1000/airi-qa-display/qa/bus'
  const rt = '/run/user/1000/airi-qa-display/qa/runtime'
  const systemBus = `unix:path=${rt}/system_bus_socket`
  const own = `XDG_RUNTIME_DIR=${rt}\nAIRI_QA_HOST_RUNTIME_DIR=/run/user/1000\nAIRI_QA_AUDIO=none\nDBUS_SYSTEM_BUS_ADDRESS=${systemBus}\n`
  const noAudio = { PULSE_SERVER: '', PIPEWIRE_REMOTE: '', PIPEWIRE_RUNTIME_DIR: '' }
  const ownEnv = { XDG_RUNTIME_DIR: rt, AIRI_QA_HOST_RUNTIME_DIR: '/run/user/1000', DBUS_SYSTEM_BUS_ADDRESS: systemBus }
  const kwinText = `HOME=/home/u\n${own}AIRI_QA_COMPOSITOR=kwin\nAIRI_QA_PORTALS=0\nWAYLAND_DISPLAY=wayland-airi-qa-qa\nDISPLAY=:2\nXAUTHORITY=\nDBUS_SESSION_BUS_ADDRESS=${bus}\nXDG_SESSION_TYPE=wayland\n`
  const kdeHost = { PATH: '/bin', XDG_CURRENT_DESKTOP: 'KDE', KDE_FULL_SESSION: 'true', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0', XDG_SESSION_TYPE: 'wayland' }

  it('reads the kwin client keys from the env file', () => {
    expect(parseSessionEnv(kwinText)).toEqual({
      compositor: 'kwin',
      portals: false,
      noActivation: false,
      outputs: 1,
      audio: 'none',
      env: {
        XDG_CURRENT_DESKTOP: 'KDE',
        XDG_SESSION_TYPE: 'wayland',
        WAYLAND_DISPLAY: 'wayland-airi-qa-qa',
        DISPLAY: ':2',
        DBUS_SESSION_BUS_ADDRESS: bus,
        ...ownEnv,
        SWAYSOCK: '',
        HYPRLAND_INSTANCE_SIGNATURE: '',
        XAUTHORITY: '',
        ...noAudio,
      },
    })
    expect(parseSessionEnv(kwinText.replace('AIRI_QA_PORTALS=0', 'AIRI_QA_PORTALS=1'))?.portals).toBe(true)
    expect(parseSessionEnv(kwinText)?.outputs).toBe(1)
    expect(parseSessionEnv(`${kwinText}AIRI_QA_OUTPUTS=2\n`)?.outputs).toBe(2)
    expect(parseSessionEnv(kwinText.replace('AIRI_QA_AUDIO=none', 'AIRI_QA_AUDIO=private'))?.audio).toBe('private')
    expect(parseSessionEnv(kwinText.replace('AIRI_QA_AUDIO=none', 'AIRI_QA_AUDIO=host'))?.audio).toBe('host')
  })

  it.each([
    ['kwin without the private runtime dir', `AIRI_QA_COMPOSITOR=kwin\nAIRI_QA_AUDIO=none\nWAYLAND_DISPLAY=w\nDISPLAY=:2\nDBUS_SESSION_BUS_ADDRESS=${bus}\n`],
    ['kwin without an audio mode', `${own.replace('AIRI_QA_AUDIO=none\n', '')}AIRI_QA_COMPOSITOR=kwin\nWAYLAND_DISPLAY=w\nDISPLAY=:2\nDBUS_SESSION_BUS_ADDRESS=${bus}\n`],
    ['kwin with an unknown audio mode', `${own.replace('AIRI_QA_AUDIO=none', 'AIRI_QA_AUDIO=loud')}AIRI_QA_COMPOSITOR=kwin\nWAYLAND_DISPLAY=w\nDISPLAY=:2\nDBUS_SESSION_BUS_ADDRESS=${bus}\n`],
    ['kwin without DISPLAY', `${own}AIRI_QA_COMPOSITOR=kwin\nWAYLAND_DISPLAY=w\nDBUS_SESSION_BUS_ADDRESS=${bus}\n`],
    ['kwin without the bus', `${own}AIRI_QA_COMPOSITOR=kwin\nWAYLAND_DISPLAY=w\nDISPLAY=:2\n`],
    ['x11 without DISPLAY', `${own}AIRI_QA_COMPOSITOR=x11\nDBUS_SESSION_BUS_ADDRESS=${bus}\n`],
    ['sway without SWAYSOCK', `${own}AIRI_QA_COMPOSITOR=sway\nWAYLAND_DISPLAY=wayland-1\nDBUS_SESSION_BUS_ADDRESS=${bus}\n`],
    ['no compositor', `${own}WAYLAND_DISPLAY=w\nDISPLAY=:2\nDBUS_SESSION_BUS_ADDRESS=${bus}\n`],
    ['an unknown compositor', `${own}AIRI_QA_COMPOSITOR=gnome\nWAYLAND_DISPLAY=w\nDISPLAY=:2\nDBUS_SESSION_BUS_ADDRESS=${bus}\n`],
    ['no system bus, as a session from before the private system bus wrote it', kwinText.replace(`DBUS_SYSTEM_BUS_ADDRESS=${systemBus}\n`, '')],
    ['an empty system bus', kwinText.replace(`DBUS_SYSTEM_BUS_ADDRESS=${systemBus}`, 'DBUS_SYSTEM_BUS_ADDRESS=')],
    ['the host system bus', kwinText.replace(`DBUS_SYSTEM_BUS_ADDRESS=${systemBus}`, 'DBUS_SYSTEM_BUS_ADDRESS=unix:path=/run/dbus/system_bus_socket')],
    ['a system bus outside its private runtime directory', kwinText.replace(`DBUS_SYSTEM_BUS_ADDRESS=${systemBus}`, 'DBUS_SYSTEM_BUS_ADDRESS=unix:path=/run/user/1000/airi-qa-display/other/runtime/system_bus_socket')],
  ])('treats a file with %s as not ready', (_, text) => {
    expect(parseSessionEnv(text)).toBeNull()
  })

  it.each([
    ['kwin', kwinText, { PATH: '/bin', AIRI_QA_DISPLAY: 'qa', AIRI_QA_DISPLAY_SESSION: 'qa', KDE_FULL_SESSION: 'true', KDE_SESSION_VERSION: '6', XDG_CURRENT_DESKTOP: 'KDE', XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-airi-qa-qa', DISPLAY: ':2', DBUS_SESSION_BUS_ADDRESS: bus, ...ownEnv }],
    ['x11', `${own}AIRI_QA_COMPOSITOR=x11\nDISPLAY=:90\nDBUS_SESSION_BUS_ADDRESS=${bus}\nXDG_SESSION_TYPE=x11\n`, { PATH: '/bin', AIRI_QA_DISPLAY: 'qa', AIRI_QA_DISPLAY_SESSION: 'qa', XDG_CURRENT_DESKTOP: 'Openbox', XDG_SESSION_TYPE: 'x11', DISPLAY: ':90', DBUS_SESSION_BUS_ADDRESS: bus, ...ownEnv }],
    ['sway with Xwayland', `${own}AIRI_QA_COMPOSITOR=sway\nWAYLAND_DISPLAY=wayland-1\nSWAYSOCK=/run/user/1000/sway-ipc.1000.7.sock\nDISPLAY=:3\nDBUS_SESSION_BUS_ADDRESS=${bus}\n`, { PATH: '/bin', AIRI_QA_DISPLAY: 'qa', AIRI_QA_DISPLAY_SESSION: 'qa', XDG_CURRENT_DESKTOP: 'sway', XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-1', SWAYSOCK: '/run/user/1000/sway-ipc.1000.7.sock', DISPLAY: ':3', DBUS_SESSION_BUS_ADDRESS: bus, ...ownEnv }],
    ['sway without Xwayland', `${own}AIRI_QA_COMPOSITOR=sway\nWAYLAND_DISPLAY=wayland-1\nSWAYSOCK=/run/user/1000/sway-ipc.1000.7.sock\nDBUS_SESSION_BUS_ADDRESS=${bus}\n`, { PATH: '/bin', AIRI_QA_DISPLAY: 'qa', AIRI_QA_DISPLAY_SESSION: 'qa', XDG_CURRENT_DESKTOP: 'sway', XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-1', SWAYSOCK: '/run/user/1000/sway-ipc.1000.7.sock', DBUS_SESSION_BUS_ADDRESS: bus, ...ownEnv }],
  ])('turns an inherited KDE host environment into the exact %s client environment', (_, text, expected) => {
    expect(clientEnv({ ...kdeHost, DBUS_SYSTEM_BUS_ADDRESS: 'unix:path=/run/dbus/system_bus_socket', XDG_RUNTIME_DIR: '/run/user/1000', XAUTHORITY: '/run/user/1000/xauth_x', SWAYSOCK: '/x', HYPRLAND_INSTANCE_SIGNATURE: 'h', KDE_SESSION_VERSION: '6', PULSE_SERVER: 'unix:/run/user/1000/pulse/native', PIPEWIRE_REMOTE: 'pipewire-0', PIPEWIRE_RUNTIME_DIR: '/run/user/1000' }, parseSessionEnv(text)!.env, 'qa')).toEqual(expected)
  })

  it('takes the no-activation mode from the record the unit made, never from an inherited variable', () => {
    expect(parseSessionEnv(kwinText, true)?.noActivation).toBe(true)
    expect(parseSessionEnv(`${kwinText}AIRI_QA_NO_ACTIVATION=1\nnoActivation=true\n`)?.noActivation).toBe(false)
  })

  it('prints shell exports that unset deleted keys', () => {
    expect(shellExports(parseSessionEnv(kwinText)!.env, 'qa')).toBe([
      'export AIRI_QA_DISPLAY=qa',
      'export AIRI_QA_DISPLAY_SESSION=qa',
      'export XDG_CURRENT_DESKTOP=KDE',
      'export XDG_SESSION_TYPE=wayland',
      'export WAYLAND_DISPLAY=wayland-airi-qa-qa',
      'export DISPLAY=:2',
      `export DBUS_SESSION_BUS_ADDRESS=${bus}`,
      `export DBUS_SYSTEM_BUS_ADDRESS=${systemBus}`,
      `export XDG_RUNTIME_DIR=${rt}`,
      'export AIRI_QA_HOST_RUNTIME_DIR=/run/user/1000',
      'unset SWAYSOCK',
      'unset HYPRLAND_INSTANCE_SIGNATURE',
      'unset XAUTHORITY',
      'unset PULSE_SERVER',
      'unset PIPEWIRE_REMOTE',
      'unset PIPEWIRE_RUNTIME_DIR',
    ].join('\n'))
  })
})

describe('qa display on macOS', () => {
  it('runs the command on the desktop with the display and the Mac kept awake', () => {
    expect(qaDisplayHostPlan('darwin', { command: 'run', noActivation: false, argv: ['pnpm', 'qa:bench', '--runs', '3'] })).toEqual({ kind: 'spawn', command: 'caffeinate', args: ['-di', 'pnpm', 'qa:bench', '--runs', '3'] })
  })

  it('refuses run --no-activation, which the desktop session bus cannot honor', () => {
    expect(qaDisplayHostPlan('darwin', { command: 'run', noActivation: true, argv: ['x'] })).toEqual({ kind: 'refuse', message: '--no-activation needs a Linux session; on macOS the command would run on your desktop.' })
  })

  it('has nothing to stop on down', () => {
    expect(qaDisplayHostPlan('darwin', { command: 'down', noActivation: false, argv: [] })).toMatchObject({ kind: 'done' })
  })

  it.each(['up', 'status', 'env', 'shot', 'pointer'] as const)('refuses %s, which needs a Linux session', (command) => {
    expect(qaDisplayHostPlan('darwin', { command, noActivation: false, argv: [] })).toMatchObject({ kind: 'refuse' })
  })

  it('refuses Windows', () => {
    expect(qaDisplayHostPlan('win32', { command: 'run', noActivation: false, argv: ['pnpm', 'qa:bench'] })).toMatchObject({ kind: 'refuse' })
  })
})

describe('qa display down', () => {
  it('reads the unit state from its ActiveState, keeping transitional states apart from active', () => {
    const states = ['active', 'activating', 'deactivating', 'reloading', 'inactive', 'failed'].map(stdout => qaDisplayUnitState({ status: 0, stdout: `${stdout}\n` }))
    expect(states).toEqual(['active', 'changing', 'changing', 'active', 'stopped', 'stopped'])
    expect(qaDisplayUnitState({ status: 1, stdout: '' })).toBe('unknown')
    expect(qaDisplayUnitState({ status: 0, stdout: '' })).toBe('unknown')
    expect(qaDisplayUnitState({ status: null, stdout: '' })).toBe('unknown')
  })

  it('stops a running unit and removes its session directory', () => {
    expect(qaDisplayDownPlan('qa', { unit: 'active', dirExists: true })).toEqual({ stopUnit: true, removeDir: true, message: 'stopped "qa".' })
    expect(qaDisplayDownPlan('qa', { unit: 'changing', dirExists: true })).toEqual({ stopUnit: true, removeDir: true, message: 'stopped "qa".' })
  })

  it('removes the directory a session left behind when its unit already stopped', () => {
    expect(qaDisplayDownPlan('mcp-4194304', { unit: 'stopped', dirExists: true })).toEqual({ stopUnit: false, removeDir: true, message: '"mcp-4194304" was not running; removed the session directory it left behind.' })
  })

  it('has nothing to do without a unit or a directory', () => {
    expect(qaDisplayDownPlan('qa', { unit: 'stopped', dirExists: false })).toEqual({ stopUnit: false, removeDir: false, message: '"qa" is not running.' })
  })

  it('keeps the directory when systemd cannot say whether the unit runs', () => {
    expect(qaDisplayDownPlan('qa', { unit: 'unknown', dirExists: true })).toMatchObject({ error: expect.stringContaining('"qa"') })
  })
})

describe('qa display up', () => {
  it('reuses a running unit whose session is ready', () => {
    expect(qaDisplayUpPlan('qa', { unit: 'active', sessionReady: true, dirExists: true })).toEqual({ reuse: true })
  })

  it('clears a stopped session as down does before it starts a new one', () => {
    expect(qaDisplayUpPlan('qa', { unit: 'stopped', sessionReady: false, dirExists: true })).toMatchObject({ stopUnit: false, removeDir: true })
    expect(qaDisplayUpPlan('qa', { unit: 'active', sessionReady: false, dirExists: true })).toMatchObject({ stopUnit: true, removeDir: true })
  })

  it('replaces a unit that is shutting down instead of reusing its session', () => {
    expect(qaDisplayUpPlan('qa', { unit: 'changing', sessionReady: true, dirExists: true })).toMatchObject({ stopUnit: true, removeDir: true })
  })

  it('keeps the directory when systemd cannot say whether the unit runs', () => {
    expect(qaDisplayUpPlan('qa', { unit: 'unknown', sessionReady: false, dirExists: true })).toMatchObject({ error: expect.stringContaining('"qa"') })
  })
})

describe('qa display session reuse', () => {
  const running = { compositor: 'kwin', portals: false, noActivation: false, outputs: 1, audio: 'none' } as const
  const conflict = (argv: string[], session: Partial<Parameters<typeof qaDisplayReuseConflict>[1]>) => {
    const args = parseQaDisplayArgs(argv)
    if ('error' in args)
      throw new Error(args.error)
    return qaDisplayReuseConflict(args, { ...running, ...session })
  }

  it.each([
    ['no flags on an ordinary session', ['up'], {}, false],
    ['no flags on a session without activation', ['run', '--', 'x'], { noActivation: true }, false],
    ['--no-activation on a session without activation', ['up', '--no-activation'], { noActivation: true }, false],
    ['--no-activation on an ordinary session', ['run', '--no-activation', '--', 'x'], {}, true],
    ['--no-activation on a session with portals', ['up', '--no-activation'], { portals: true }, true],
    ['--portals on a session without activation', ['up', '--portals'], { noActivation: true }, true],
    ['no flags on a session with portals, outputs, and audio', ['up'], { portals: true, outputs: 2, audio: 'private' }, false],
    ['another compositor', ['up', '--compositor', 'x11'], {}, true],
    ['another output count', ['up', '--outputs', '2'], {}, true],
    ['another audio mode', ['up', '--private-audio'], {}, true],
  ] as const)('compares the request with the running session: %s', (_, argv, session, expected) => {
    expect(conflict([...argv], session)).toBe(expected)
  })

  it('refuses an ordinary session that replaced a --no-activation one before it was ready', () => {
    const started = { name: 'qa', portals: false, noActivation: true, outputs: 1, audio: 'none' } as const

    expect(qaDisplaySessionRefusal(started, running, 'started')).toContain('"qa" was replaced during startup')
    expect(qaDisplaySessionRefusal(started, { ...running, noActivation: true }, 'started')).toBeNull()
    expect(qaDisplaySessionRefusal({ ...started, noActivation: false }, running, 'started')).toBeNull()
  })
})

describe('qa display host session guard', () => {
  const bus = 'unix:path=/run/user/1000/airi-qa-display/lsp/bus'
  const kwinText = `XDG_RUNTIME_DIR=/run/user/1000/airi-qa-display/lsp/runtime\nDBUS_SYSTEM_BUS_ADDRESS=unix:path=/run/user/1000/airi-qa-display/lsp/runtime/system_bus_socket\nAIRI_QA_HOST_RUNTIME_DIR=/run/user/1000\nAIRI_QA_COMPOSITOR=kwin\nAIRI_QA_AUDIO=none\nAIRI_QA_PORTALS=0\nWAYLAND_DISPLAY=wayland-airi-qa-lsp\nDISPLAY=:2\nDBUS_SESSION_BUS_ADDRESS=${bus}\nXDG_SESSION_TYPE=wayland\n`
  const session = parseSessionEnv(kwinText)!
  const kdeHost = { PATH: '/bin', XDG_CURRENT_DESKTOP: 'KDE', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0', XDG_SESSION_TYPE: 'wayland', XDG_RUNTIME_DIR: '/run/user/1000', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus', DBUS_SYSTEM_BUS_ADDRESS: 'unix:path=/run/dbus/system_bus_socket' }
  const inside = clientEnv(kdeHost, session.env, 'lsp')
  const guard = (overrides: Partial<Parameters<typeof qaDisplayGuard>[0]>) => qaDisplayGuard({ command: 'qa:smoke', platform: 'linux', env: inside, allowHostSession: false, session, unitActive: true, systemBusRunning: true, ...overrides })

  it('lets a command run inside the live session it names', () => {
    expect(guard({})).toEqual({ ok: true })
  })

  it('refuses the older AIRI_QA_DISPLAY name alone as a session marker', () => {
    expect(guard({ env: { ...inside, AIRI_QA_DISPLAY_SESSION: undefined } }).ok).toBe(false)
  })

  it.each([
    ['no session marker', { env: kdeHost }, 'AIRI_QA_DISPLAY_SESSION is not set'],
    ['a marker that is not a session name', { env: { ...inside, AIRI_QA_DISPLAY_SESSION: '../x' } }, 'is not a qa:display session name'],
    ['a stale marker whose unit stopped', { unitActive: false }, 'the qa:display session "lsp" is not running'],
    ['a stale marker whose env file is gone', { session: null }, 'the qa:display session "lsp" is not running'],
    ['a marker set by hand on the host display', { env: { ...kdeHost, AIRI_QA_DISPLAY_SESSION: 'lsp' } }, 'does not match the qa:display session "lsp"'],
    ['the host bus inside the session', { env: { ...inside, DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' } }, 'DBUS_SESSION_BUS_ADDRESS does not match'],
    ['no bus inherited inside the session', { env: { ...inside, DBUS_SESSION_BUS_ADDRESS: undefined } }, 'DBUS_SESSION_BUS_ADDRESS does not match'],
    ['a host sway socket leaking into a kwin session', { env: { ...inside, SWAYSOCK: '/run/user/1000/sway.sock' } }, 'SWAYSOCK does not match'],
    ['a crashed private system bus', { systemBusRunning: false }, 'the private system bus of the qa:display session "lsp" is not running'],
    ['the host system bus inside the session', { env: { ...inside, DBUS_SYSTEM_BUS_ADDRESS: 'unix:path=/run/dbus/system_bus_socket' } }, 'DBUS_SYSTEM_BUS_ADDRESS does not match'],
    ['no system bus inside the session, so clients would fall back to the host one', { env: { ...inside, DBUS_SYSTEM_BUS_ADDRESS: undefined } }, 'DBUS_SYSTEM_BUS_ADDRESS does not match'],
    ['a host pulse server leaking into the session', { env: { ...inside, PULSE_SERVER: 'unix:/run/user/1000/pulse/native' } }, 'PULSE_SERVER does not match'],
  ])('refuses on Linux with %s and names qa:display run', (_, overrides, reason) => {
    const verdict = guard(overrides)
    expect(verdict.ok).toBe(false)
    expect(verdict).toHaveProperty('message', expect.stringContaining(reason))
    expect(verdict).toHaveProperty('message', expect.stringContaining('pnpm qa:display run -- pnpm qa:smoke'))
  })

  it('lets the explicit escape hatch and other platforms through without a session', () => {
    expect(guard({ env: kdeHost, session: null, unitActive: false, systemBusRunning: false, allowHostSession: true })).toEqual({ ok: true })
    expect(guard({ env: kdeHost, session: null, unitActive: false, platform: 'win32' })).toEqual({ ok: true })
    expect(guard({ env: kdeHost, session: null, unitActive: false, platform: 'darwin' })).toEqual({ ok: true })
  })

  it('strips the escape hatch from the arguments the command parses', () => {
    expect(takeAllowHostSession(['--model', 'a.vrm', '--allow-host-session'])).toEqual({ argv: ['--model', 'a.vrm'], allowHostSession: true })
    expect(takeAllowHostSession(['run', '--say', 'hi'])).toEqual({ argv: ['run', '--say', 'hi'], allowHostSession: false })
  })
})

describe('qa display pointer', () => {
  it.each([
    ['kwin', { command: 'python3', args: ['-I', '/h/kwin-pointer.py', 'play'], input: '1000 0\n0,10,20,0' }],
    ['x11', { command: 'xdotool', args: ['mousemove', '10', '20'] }],
    ['sway', { command: 'swaymsg', args: ['seat', '-', 'cursor', 'set', '10', '20'] }],
  ] as const)('routes %s to its pointer tool', (compositor, expected) => {
    expect(pointerCommand(compositor, { x: 10, y: 20 }, '/h/kwin-pointer.py', 1000)).toEqual(expected)
  })
})

describe('qa display run scope', () => {
  it('runs the command in the session run scope and restores the session runtime directory and bus for it', () => {
    const scope = ['--user', '--scope', '--quiet', '--collect', '--unit=airi-qa-display-lsp.run-42.scope', '--', 'env']
    const restore = ['XDG_RUNTIME_DIR=/run/user/1000/airi-qa-display/lsp/runtime', 'DBUS_SESSION_BUS_ADDRESS=unix:path=/b']
    expect(qaDisplayRunArgs('lsp', 42, { XDG_RUNTIME_DIR: '/run/user/1000/airi-qa-display/lsp/runtime', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/b' }, ['pnpm', 'qa:smoke'])).toEqual([...scope, ...restore, 'pnpm', 'qa:smoke'])
    expect(qaDisplayRunArgs('lsp', 42, {}, ['x'])).toEqual(['--user', '--scope', '--quiet', '--collect', '--unit=airi-qa-display-lsp.run-42.scope', '--', 'env', '-u', 'XDG_RUNTIME_DIR', '-u', 'DBUS_SESSION_BUS_ADDRESS', 'x'])
  })

  it.each([
    ['SIGINT', 'SIGINT'],
    ['SIGTERM', 'SIGTERM'],
    ['SIGHUP', 'SIGTERM'],
  ] as const)('passes %s to its own run scope as %s', (received, sent) => {
    expect(qaDisplayRunSignalArgs('lsp', 42, received)).toEqual(['kill', `--signal=${sent}`, 'airi-qa-display-lsp.run-42.scope'])
  })

  it('stops every run scope of the session on down, and only those', () => {
    const [verb, pattern] = qaDisplayRunScopeStopArgs('lsp')
    expect(verb).toBe('stop')
    const glob = new RegExp(`^${pattern!.replaceAll('.', '\\.').replaceAll('*', '.*')}$`)
    expect(glob.test(qaDisplayRunScopeUnit('lsp', 42))).toBe(true)
    expect(glob.test(qaDisplayRunScopeUnit('lsp-2', 42))).toBe(false)
    expect(glob.test('airi-qa-display-lsp.service')).toBe(false)
  })

  it('recognises only run scopes of the named session', () => {
    expect(isQaDisplayRunScope('lsp', 'airi-qa-display-lsp.run-42.scope')).toBe(true)
    expect(isQaDisplayRunScope('lsp', 'airi-qa-display-lsp-2.run-42.scope')).toBe(false)
    expect(isQaDisplayRunScope('lsp', 'airi-qa-display-lsp.run-x.scope')).toBe(false)
    expect(isQaDisplayRunScope('lsp', 'airi-qa-display-lsp.service')).toBe(false)
  })
})
