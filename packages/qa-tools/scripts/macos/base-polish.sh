#!/bin/bash
# One-time polish run inside the golden base VM during `pnpm qa:mac setup`.
# Keeps every future clone free of leftover Packer windows, modal ScreenCapture picker prompts,
# and active Ethernet routes while leaving AIRI itself uninstalled and ungranted in TCC.
set -euo pipefail

# Prevent macOS loginwindow, Terminal, and Finder from reopening Packer-era windows on boot.
defaults write com.apple.loginwindow TALLogoutSavesState -bool false
defaults write com.apple.loginwindow LoginwindowLaunchesRelaunchApps -bool false
defaults write com.apple.Terminal NSQuitAlwaysKeepsWindows -bool false
defaults write com.apple.finder NSQuitAlwaysKeepsWindows -bool false
rm -f "$HOME"/Library/Preferences/ByHost/com.apple.loginwindow.*.plist || true
rm -rf "$HOME/Library/Saved Application State/com.apple.Terminal.savedState" \
       "$HOME/Library/Saved Application State/com.apple.finder.savedState" || true
pkill -x Terminal || true
pkill -x Finder || true

# Pre-approve the macOS 15+/27 private-window-picker bypass for `tart-guest-agent` so `screencapture`
# never opens an interactive modal prompt during headless runs.
REPLAYD_DIR="$HOME/Library/Group Containers/group.com.apple.replayd"
mkdir -p "$REPLAYD_DIR"
APPROVALS_PLIST="$REPLAYD_DIR/ScreenCaptureApprovals.plist"
TART_AGENT_REAL="$(realpath /opt/homebrew/bin/tart-guest-agent 2>/dev/null || echo /opt/homebrew/bin/tart-guest-agent)"
python3 - "$APPROVALS_PLIST" "$TART_AGENT_REAL" <<'PY'
import datetime
import os
import plistlib
import sys

plist_path, agent_path = sys.argv[1], sys.argv[2]
data = {}
if os.path.exists(plist_path):
    try:
        with open(plist_path, 'rb') as fh:
            loaded = plistlib.load(fh)
            if isinstance(loaded, dict):
                data = loaded
    except Exception:
        data = {}

future = datetime.datetime(2035, 1, 1, 0, 0, 0)
for key in (agent_path, '/opt/homebrew/bin/tart-guest-agent', 'org.cirruslabs.tart-guest-agent'):
    data[key] = future

with open(plist_path, 'wb') as fh:
    plistlib.dump(data, fh, fmt=plistlib.FMT_BINARY)
PY

# Disable Ethernet as defense-in-depth alongside the host's blackholed `--net-fd` socketpair.
if sudo -n true 2>/dev/null; then
  for svc in "Ethernet" "USB 10/100/1000 LAN"; do
    sudo -n networksetup -setnetworkserviceenabled "$svc" off 2>/dev/null || true
  done
fi

# Confirm AIRI is not installed in the golden base image.
if [ -e "/Applications/AIRI.app" ]; then
  echo "base-polish: /Applications/AIRI.app must not exist in the golden base image" >&2
  exit 1
fi

echo "base-polish: ok"
