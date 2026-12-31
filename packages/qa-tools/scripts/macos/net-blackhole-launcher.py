"""Spawns `tart run` with a blackholed AF_UNIX SOCK_DGRAM socketpair passed via `--net-fd`.

No packets are read from or forwarded out of the peer socket, isolating the guest from the internet,
LAN, and host TCP/IP without requiring root or pfctl. Runs `tart` in its own process group and
watches `stdin` for EOF: if the parent process dies for any reason (including `SIGKILL`), the OS
closes the pipe, triggering immediate shutdown of the entire `tart` process group.

Usage:
  python3 -I net-blackhole-launcher.py <tart-bin> run <args...>
"""

from __future__ import annotations

import os
import signal
import socket
import subprocess
import sys
import threading
import time


def terminate_group(pgid: int, child: subprocess.Popen) -> None:
    if child.poll() is not None:
        return
    try:
        os.killpg(pgid, signal.SIGTERM)
    except ProcessLookupError:
        return
    deadline = time.monotonic() + 8.0
    while time.monotonic() < deadline:
        if child.poll() is not None:
            return
        time.sleep(0.1)
    if child.poll() is None:
        try:
            os.killpg(pgid, signal.SIGKILL)
        except ProcessLookupError:
            pass


def main() -> int:
    if len(sys.argv) < 3 or sys.argv[2] != 'run':
        sys.stderr.write('usage: net-blackhole-launcher.py <tart-bin> run <args...>\n')
        return 2

    tart_bin = sys.argv[1]
    tart_args = sys.argv[2:]

    sock_host, sock_vm = socket.socketpair(socket.AF_UNIX, socket.SOCK_DGRAM)
    os.set_inheritable(sock_vm.fileno(), True)
    net_fd = sock_vm.fileno()

    # Insert `--net-fd=<fd>` right after `run` so positional `<vm-name>` stays last.
    cmd = [tart_bin, 'run', f'--net-fd={net_fd}', *tart_args[1:]]
    child = subprocess.Popen(cmd, pass_fds=(net_fd,), start_new_session=True)
    sock_vm.close()
    pgid = child.pid

    def forward(signum, _frame):
        if child.poll() is None:
            try:
                os.killpg(pgid, signum)
            except ProcessLookupError:
                pass

    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, forward)

    # When invoked with a piped stdin, EOF means the parent exited (even via SIGKILL).
    # Use raw os.read(0, ...) rather than sys.stdin.buffer to avoid Python's BufferedReader
    # lock raising _enter_buffered_busy if the interpreter exits while the daemon thread waits.
    if not sys.stdin.isatty():
        def watch_parent():
            try:
                while os.read(0, 64):
                    pass
            except OSError:
                pass
            terminate_group(pgid, child)

        threading.Thread(target=watch_parent, daemon=True).start()

    try:
        return child.wait()
    finally:
        terminate_group(pgid, child)
        try:
            sock_host.close()
        except OSError:
            pass


if __name__ == '__main__':
    sys.exit(main())
