#!/usr/bin/env bash
set -euo pipefail

TARGET_UUID='model-usage-status@sblevins.dev'
PROBE_UUID='model-usage-status-runtime-probe@sblevins.dev'
EXPECTED_LABEL='Claude 5h 74% 7d 42%'
TEST_ROOT="$TMPDIR/model-usage-status-gnome-runtime"
SHELL_LOG="$TEST_ROOT/gnome-shell.log"
RUNTIME_RESULT="$TEST_ROOT/runtime-result.json"
SHELL_PID=''
BUS_PID=''
SYSTEM_BUS_PID=''

cleanup() {
  if [[ -n "$SHELL_PID" ]]; then
    kill "$SHELL_PID" 2>/dev/null || true
    wait "$SHELL_PID" 2>/dev/null || true
  fi
  if [[ -n "$BUS_PID" ]]; then
    kill "$BUS_PID" 2>/dev/null || true
    wait "$BUS_PID" 2>/dev/null || true
  fi
  if [[ -n "$SYSTEM_BUS_PID" ]]; then
    kill "$SYSTEM_BUS_PID" 2>/dev/null || true
    wait "$SYSTEM_BUS_PID" 2>/dev/null || true
  fi
}

fail() {
  printf '%s\n' "$1" >&2
  if [[ -f "$SHELL_LOG" ]]; then
    printf '%s\n' 'GNOME Shell log:' >&2
    cat "$SHELL_LOG" >&2
  fi
  exit 1
}

extension_is_active() {
  gnome-extensions info "$TARGET_UUID" 2>/dev/null |
    grep -Eq 'State:[[:space:]]+ACTIVE'
}

panel_has_expected_label() {
  jq -e --arg expected "$EXPECTED_LABEL" \
    '.visible == true and .label == $expected' \
    "$RUNTIME_RESULT" >/dev/null 2>&1
}

panel_is_absent() {
  jq -e '.visible == false and .label == null' \
    "$RUNTIME_RESULT" >/dev/null 2>&1
}

shell_is_running() {
  [[ -n "$SHELL_PID" ]] && kill -0 "$SHELL_PID" 2>/dev/null
}

wait_for_active_panel() {
  local phase=$1
  for _attempt in $(seq 1 120); do
    shell_is_running || fail "GNOME Shell exited during $phase"
    if extension_is_active && panel_has_expected_label; then
      return
    fi
    sleep 0.25
  done
  gnome-extensions info "$TARGET_UUID" >&2 || true
  [[ ! -f "$RUNTIME_RESULT" ]] || cat "$RUNTIME_RESULT" >&2
  fail "The extension did not remain active with fixture values during $phase"
}

assert_active_panel() {
  local phase=$1
  extension_is_active || fail "The extension became inactive during $phase"
  panel_has_expected_label || fail "The panel label changed during $phase"
}

wait_for_disabled_panel() {
  for _attempt in $(seq 1 80); do
    shell_is_running || fail 'GNOME Shell exited while disabling the extension'
    if ! extension_is_active && panel_is_absent; then
      return
    fi
    sleep 0.25
  done
  fail 'The extension did not leave the panel when disabled'
}

trap cleanup EXIT
rm -rf "$TEST_ROOT"
mkdir -p \
  "$TEST_ROOT/home/.config/model-usage-status" \
  "$TEST_ROOT/home/.local/share/gnome-shell/extensions" \
  "$TEST_ROOT/home/.cache" \
  "$TEST_ROOT/runtime"
chmod 700 "$TEST_ROOT/runtime"

export HOME="$TEST_ROOT/home"
export XDG_CONFIG_HOME="$HOME/.config"
export XDG_DATA_HOME="$HOME/.local/share"
export XDG_CACHE_HOME="$HOME/.cache"
export XDG_RUNTIME_DIR="$TEST_ROOT/runtime"
export GSETTINGS_BACKEND=keyfile
export MODEL_USAGE_STATUS_RUNTIME_RESULT="$RUNTIME_RESULT"
export GBM_BACKENDS_PATH="$MESA_PATH/lib/gbm"
export LIBGL_DRIVERS_PATH="$MESA_PATH/lib/dri"
export LIBGL_ALWAYS_SOFTWARE=1
export MESA_LOADER_DRIVER_OVERRIDE=llvmpipe
export __EGL_VENDOR_LIBRARY_FILENAMES="$MESA_PATH/share/glvnd/egl_vendor.d/50_mesa.json"

cp -R \
  "$MODEL_USAGE_STATUS_PACKAGE/share/gnome-shell/extensions/$TARGET_UUID" \
  "$XDG_DATA_HOME/gnome-shell/extensions/$TARGET_UUID"
cp -R \
  "$GNOME_RUNTIME_PROBE" \
  "$XDG_DATA_HOME/gnome-shell/extensions/$PROBE_UUID"

cat >"$XDG_CONFIG_HOME/model-usage-status/config.json" <<EOF
{"providers":["claude"],"refreshSeconds":300,"commandTimeoutSeconds":5,"binary":"$QUOTA_AXI_FIXTURE"}
EOF

GSETTINGS_SCHEMA_DIR="$GNOME_SHELL_SCHEMA_DIR" \
  gsettings set org.gnome.shell enabled-extensions "['$TARGET_UUID', '$PROBE_UUID']"

"$DBUS_DAEMON" \
  --config-file="$DBUS_SESSION_CONFIG" \
  --fork \
  --print-address=1 \
  --print-pid=1 >"$TEST_ROOT/session-bus"
export DBUS_SESSION_BUS_ADDRESS="$(sed -n '1p' "$TEST_ROOT/session-bus")"
BUS_PID="$(sed -n '2p' "$TEST_ROOT/session-bus")"

"$DBUS_DAEMON" \
  --config-file="$DBUS_SESSION_CONFIG" \
  --fork \
  --print-address=1 \
  --print-pid=1 >"$TEST_ROOT/system-bus"
export DBUS_SYSTEM_BUS_ADDRESS="$(sed -n '1p' "$TEST_ROOT/system-bus")"
SYSTEM_BUS_PID="$(sed -n '2p' "$TEST_ROOT/system-bus")"

gnome-shell \
  --devkit \
  --headless \
  --virtual-monitor 1280x720 >"$SHELL_LOG" 2>&1 &
SHELL_PID=$!

wait_for_active_panel 'startup'
sleep 2
assert_active_panel 'startup stability check'

gnome-extensions disable "$TARGET_UUID"
wait_for_disabled_panel

gnome-extensions enable "$TARGET_UUID"
wait_for_active_panel 'disable and enable lifecycle'
sleep 2
assert_active_panel 'reenabled stability check'

if grep -E -B 2 -A 20 \
  'JS ERROR|SyntaxError:|TypeError:|ReferenceError:|Error:' \
  "$SHELL_LOG" | grep -F "$TARGET_UUID" >"$TEST_ROOT/extension-errors"; then
  cat "$TEST_ROOT/extension-errors" >&2
  fail 'GNOME Shell logged an extension-specific JavaScript error'
fi

touch "$out"
