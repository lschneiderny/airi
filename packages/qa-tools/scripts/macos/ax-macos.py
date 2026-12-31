"""macOS Accessibility (AXUIElement) inspection and window actions via ApplicationServices.

Run with `python3 -I ax-macos.py <command>`. Every command prints one JSON object on stdout.

Uses `kTCCServiceAccessibility` directly through `ctypes`, avoiding AppleEvents (`osascript` / `System Events`),
which can block on a separate Automation TCC prompt under `tart-guest-agent`.

Commands:
  probe                            Reports whether this process is trusted for Accessibility.
  inspect <pid>                    Lists the app's AXWindows (with frame) and AXExtrasMenuBar tray items (with frame).
  close-window <pid> <title>       Presses AXCloseButton on the first window whose AXTitle matches `<title>`.
"""

from __future__ import annotations

import ctypes
import json
import sys

K_CF_STRING_ENCODING_UTF8 = 0x08000100
K_AX_VALUE_CGPOINT_TYPE = 1
K_AX_VALUE_CGSIZE_TYPE = 2


class CGPoint(ctypes.Structure):
    _fields_ = [('x', ctypes.c_double), ('y', ctypes.c_double)]


class CGSize(ctypes.Structure):
    _fields_ = [('width', ctypes.c_double), ('height', ctypes.c_double)]


def load():
    cf = ctypes.CDLL('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
    appserv = ctypes.CDLL('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices')

    vp = ctypes.c_void_p
    i32 = ctypes.c_int32
    u32 = ctypes.c_uint32
    idx = ctypes.c_long

    cf.CFStringCreateWithCString.argtypes = [vp, ctypes.c_char_p, u32]
    cf.CFStringCreateWithCString.restype = vp
    cf.CFStringGetCString.argtypes = [vp, ctypes.c_char_p, idx, u32]
    cf.CFStringGetCString.restype = ctypes.c_bool
    cf.CFArrayGetCount.argtypes = [vp]
    cf.CFArrayGetCount.restype = idx
    cf.CFArrayGetValueAtIndex.argtypes = [vp, idx]
    cf.CFArrayGetValueAtIndex.restype = vp
    cf.CFRelease.argtypes = [vp]
    cf.CFRelease.restype = None
    cf.CFGetTypeID.argtypes = [vp]
    cf.CFGetTypeID.restype = ctypes.c_ulong
    cf.CFStringGetTypeID.argtypes = []
    cf.CFStringGetTypeID.restype = ctypes.c_ulong
    cf.CFArrayGetTypeID.argtypes = []
    cf.CFArrayGetTypeID.restype = ctypes.c_ulong

    appserv.AXIsProcessTrusted.argtypes = []
    appserv.AXIsProcessTrusted.restype = ctypes.c_bool
    appserv.AXUIElementCreateApplication.argtypes = [i32]
    appserv.AXUIElementCreateApplication.restype = vp
    appserv.AXUIElementCopyAttributeValue.argtypes = [vp, vp, ctypes.POINTER(vp)]
    appserv.AXUIElementCopyAttributeValue.restype = i32
    appserv.AXUIElementPerformAction.argtypes = [vp, vp]
    appserv.AXUIElementPerformAction.restype = i32
    appserv.AXValueGetValue.argtypes = [vp, u32, vp]
    appserv.AXValueGetValue.restype = ctypes.c_bool
    return cf, appserv


def emit(value):
    print(json.dumps(value, separators=(',', ':')))


def fail(message: str, code: int = 1):
    sys.stderr.write(f'{message}\n')
    sys.exit(code)


def cfstr(cf, text: str):
    return cf.CFStringCreateWithCString(None, text.encode('utf-8'), K_CF_STRING_ENCODING_UTF8)


def from_cfstr(cf, ref) -> str | None:
    if not ref or cf.CFGetTypeID(ref) != cf.CFStringGetTypeID():
        return None
    buf = ctypes.create_string_buffer(4096)
    if cf.CFStringGetCString(ref, buf, 4096, K_CF_STRING_ENCODING_UTF8):
        return buf.value.decode('utf-8', errors='replace')
    return None


def get_attr(cf, appserv, elem, name: str):
    key = cfstr(cf, name)
    out = ctypes.c_void_p()
    err = appserv.AXUIElementCopyAttributeValue(elem, key, ctypes.byref(out))
    cf.CFRelease(key)
    if err != 0 or not out.value:
        return None
    return out.value


def get_array(cf, appserv, elem, name: str):
    ref = get_attr(cf, appserv, elem, name)
    if not ref:
        return None
    if cf.CFGetTypeID(ref) != cf.CFArrayGetTypeID():
        cf.CFRelease(ref)
        return None
    count = cf.CFArrayGetCount(ref)
    return ref, [cf.CFArrayGetValueAtIndex(ref, i) for i in range(count)]


def get_frame(cf, appserv, elem) -> dict[str, float] | None:
    pos_ref = get_attr(cf, appserv, elem, 'AXPosition')
    size_ref = get_attr(cf, appserv, elem, 'AXSize')
    if not pos_ref or not size_ref:
        if pos_ref:
            cf.CFRelease(pos_ref)
        if size_ref:
            cf.CFRelease(size_ref)
        return None
    pt = CGPoint()
    sz = CGSize()
    ok_pt = appserv.AXValueGetValue(pos_ref, K_AX_VALUE_CGPOINT_TYPE, ctypes.byref(pt))
    ok_sz = appserv.AXValueGetValue(size_ref, K_AX_VALUE_CGSIZE_TYPE, ctypes.byref(sz))
    cf.CFRelease(pos_ref)
    cf.CFRelease(size_ref)
    if not (ok_pt and ok_sz):
        return None
    return {
        'x': round(pt.x, 1),
        'y': round(pt.y, 1),
        'width': round(sz.width, 1),
        'height': round(sz.height, 1),
    }


def read_summary(cf, appserv, elem) -> dict:
    role_ref = get_attr(cf, appserv, elem, 'AXRole')
    title_ref = get_attr(cf, appserv, elem, 'AXTitle')
    desc_ref = get_attr(cf, appserv, elem, 'AXDescription')
    summary = {
        'role': from_cfstr(cf, role_ref),
        'title': from_cfstr(cf, title_ref),
        'desc': from_cfstr(cf, desc_ref),
        'frame': get_frame(cf, appserv, elem),
    }
    for ref in (role_ref, title_ref, desc_ref):
        if ref:
            cf.CFRelease(ref)
    return summary


def cmd_probe():
    _, appserv = load()
    emit({'trusted': bool(appserv.AXIsProcessTrusted())})


def cmd_inspect(pid: int):
    cf, appserv = load()
    app = appserv.AXUIElementCreateApplication(pid)
    try:
        windows = []
        win_arr = get_array(cf, appserv, app, 'AXWindows')
        if win_arr:
            ref, items = win_arr
            for win in items:
                windows.append(read_summary(cf, appserv, win))
            cf.CFRelease(ref)

        tray_items = []
        extras = get_attr(cf, appserv, app, 'AXExtrasMenuBar')
        if extras:
            arr = get_array(cf, appserv, extras, 'AXChildren')
            if arr:
                ref, items = arr
                for item in items:
                    tray_items.append(read_summary(cf, appserv, item))
                cf.CFRelease(ref)
            cf.CFRelease(extras)

        emit({
            'trusted': bool(appserv.AXIsProcessTrusted()),
            'pid': pid,
            'windows': windows,
            'trayItems': tray_items,
        })
    finally:
        cf.CFRelease(app)


def cmd_close_window(pid: int, title: str):
    cf, appserv = load()
    app = appserv.AXUIElementCreateApplication(pid)
    try:
        win_arr = get_array(cf, appserv, app, 'AXWindows')
        if not win_arr:
            emit({'closed': False, 'reason': 'no-windows'})
            return
        ref, items = win_arr
        try:
            for win in items:
                title_ref = get_attr(cf, appserv, win, 'AXTitle')
                win_title = from_cfstr(cf, title_ref)
                if title_ref:
                    cf.CFRelease(title_ref)
                if win_title != title:
                    continue
                close_btn = get_attr(cf, appserv, win, 'AXCloseButton')
                if not close_btn:
                    emit({'closed': False, 'reason': 'no-close-button'})
                    return
                act = cfstr(cf, 'AXPress')
                err = appserv.AXUIElementPerformAction(close_btn, act)
                cf.CFRelease(act)
                cf.CFRelease(close_btn)
                emit({'closed': err == 0, 'err': err})
                return
            emit({'closed': False, 'reason': 'window-not-found'})
        finally:
            cf.CFRelease(ref)
    finally:
        cf.CFRelease(app)


def main():
    if len(sys.argv) < 2:
        fail('usage: ax-macos.py probe | inspect <pid> | close-window <pid> <title>', 2)
    cmd = sys.argv[1]
    if cmd == 'probe':
        cmd_probe()
    elif cmd == 'inspect' and len(sys.argv) == 3:
        cmd_inspect(int(sys.argv[2]))
    elif cmd == 'close-window' and len(sys.argv) == 4:
        cmd_close_window(int(sys.argv[2]), sys.argv[3])
    else:
        fail('usage: ax-macos.py probe | inspect <pid> | close-window <pid> <title>', 2)


if __name__ == '__main__':
    main()
