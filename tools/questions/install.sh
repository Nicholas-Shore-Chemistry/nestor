#!/usr/bin/env bash
# Installs nestor-questions for the desktop user who runs it: ~/.local/bin/nestor-questions and a menu entry.
#   install.sh             check prerequisites, offer to install what is missing (asks first), install the two files
#   install.sh --check     report only, change nothing
#   install.sh --uninstall remove the two files (and the private venv, after asking); --purge also removes
#                          ~/.config/nestor-questions and ~/.local/state/nestor-questions
set -euo pipefail

NAME=nestor-questions
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BIN_DIR="$HOME/.local/bin"
APP_DIR="$HOME/.local/share/applications"
VENV="$HOME/.local/share/$NAME/venv"
README_URL="https://github.com/Nicholas-Shore-Chemistry/nestor/blob/main/tools/questions/README.md"

mode=install
purge=0
for a in "$@"; do
  case "$a" in
    --check) mode=check ;;
    --uninstall) mode=uninstall ;;
    --purge) purge=1 ;;
    -h|--help) sed -n '2,6p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "install.sh: unknown option $a" >&2; exit 2 ;;
  esac
done
if [ "$purge" = 1 ] && [ "$mode" != uninstall ]; then
  echo "install.sh: --purge goes with --uninstall" >&2
  exit 2
fi

if [ "$(id -u)" = 0 ]; then
  echo "install.sh: run this as your desktop user, not as root (it asks before it uses sudo)." >&2
  exit 1
fi

ask() { # ask "question" -> 0 only on y or yes
  local ans=""
  printf '%s [y/N] ' "$1"
  read -r ans || ans=""
  case "$ans" in y|Y|yes|Yes|YES) return 0 ;; *) return 1 ;; esac
}

# ---------------------------------------------------------------------------------------------------- checks

PY_VERSION_CODE='import sys; v=sys.version_info; print("%d.%d.%d" % v[:3], "ok" if v >= (3, 9) else "old")'
QT_CODE='from PyQt5.QtCore import PYQT_VERSION_STR as p, QT_VERSION_STR as q
t = tuple(int(x) for x in q.split(".")[:2])
print(p, q, "ok" if t >= (5, 14) else "old")'

py_status="" ; qt_status="" ; PY=""

check_python() { # $1 = interpreter; sets py_status
  local out
  if ! command -v "$1" >/dev/null 2>&1; then py_status="missing"; return 1; fi
  out="$("$1" -c "$PY_VERSION_CODE" 2>/dev/null)" || { py_status="missing"; return 1; }
  case "$out" in
    *" ok") py_status="found ${out% ok}"; return 0 ;;
    *) py_status="too old (${out% old}; 3.9 or newer needed)"; return 1 ;;
  esac
}

check_qt() { # $1 = interpreter; sets qt_status
  local out
  out="$("$1" -c "$QT_CODE" 2>/dev/null)" || { qt_status="missing"; return 1; }
  set -- $out
  case "$3" in
    ok) qt_status="found PyQt5 $1, Qt $2"; return 0 ;;
    *) qt_status="too old (PyQt5 $1, Qt $2; Qt 5.14 or newer needed)"; return 1 ;;
  esac
}

# Sets PY to the interpreter the viewer will use: the private venv if it works, else python3. Returns 1 if either
# prerequisite is missing.
check_all() {
  if [ -x "$VENV/bin/python" ] && check_python "$VENV/bin/python" && check_qt "$VENV/bin/python"; then
    PY="$VENV/bin/python"
    py_status="$py_status (venv)"
    return 0
  fi
  PY=python3
  local ok=0
  check_python python3 || ok=1
  if [ "$ok" = 0 ]; then check_qt python3 || ok=1; else qt_status="missing (needs Python first)"; fi
  return "$ok"
}

print_table() {
  local session="none found (the viewer needs an X11 or Wayland session)"
  if [ -n "${WAYLAND_DISPLAY:-}" ]; then session="Wayland"; elif [ -n "${DISPLAY:-}" ]; then session="X11"; fi
  local onpath="no (add it to PATH, or start the viewer from the menu)"
  case ":$PATH:" in *":$BIN_DIR:"*) onpath="yes" ;; esac
  printf '%-24s %s\n' "Prerequisite" "Status"
  printf '%-24s %s\n' "Python 3.9+" "$py_status"
  printf '%-24s %s\n' "PyQt5 5.15 (Qt 5.14+)" "$qt_status"
  printf '%-24s %s\n' "Desktop session" "$session"
  printf '%-24s %s\n' "~/.local/bin on PATH" "$onpath"
}

PM="" ; PKG_CMD=()
detect_pm() {
  if command -v apt-get >/dev/null 2>&1; then PM=apt-get; PKG_CMD=(sudo apt-get install -y python3 python3-pyqt5)
  elif command -v dnf >/dev/null 2>&1; then PM=dnf; PKG_CMD=(sudo dnf install -y python3 python3-qt5)
  elif command -v pacman >/dev/null 2>&1; then PM=pacman; PKG_CMD=(sudo pacman -S --needed python python-pyqt5)
  elif command -v zypper >/dev/null 2>&1; then PM=zypper; PKG_CMD=(sudo zypper install python3 python3-qt5)
  else PM=""; PKG_CMD=(); fi
}

offer_venv() { # 0 if PyQt5 now works from the private venv
  check_python python3 >/dev/null 2>&1 || return 1
  echo
  echo "Instead of system packages, PyQt5 can go into a private venv: $VENV (pip install PyQt5, no sudo)."
  ask "Create it now?" || return 1
  python3 -m venv "$VENV" || { echo "install.sh: python3 -m venv failed (Debian/Ubuntu: python3-venv)." >&2; return 1; }
  "$VENV/bin/pip" install PyQt5 || { echo "install.sh: pip install PyQt5 failed." >&2; return 1; }
  return 0
}

# ---------------------------------------------------------------------------------------------------- modes

do_check() {
  local rc=0
  check_all || rc=1
  print_table
  if [ "$rc" = 1 ]; then
    detect_pm
    echo
    if [ -n "$PM" ]; then
      echo "Missing. install.sh would offer to run: ${PKG_CMD[*]}"
    else
      echo "Missing, and no known package manager was found. See $README_URL"
    fi
  else
    echo
    echo "All prerequisites found (interpreter: $PY)."
  fi
  return "$rc"
}

do_uninstall() {
  rm -f "$BIN_DIR/$NAME" "$APP_DIR/$NAME.desktop"
  echo "Removed $BIN_DIR/$NAME and $APP_DIR/$NAME.desktop."
  if [ -d "$VENV" ]; then
    if ask "Remove the private venv $VENV too?"; then rm -rf "$(dirname "$VENV")"; echo "Removed $VENV."; fi
  fi
  if [ "$purge" = 1 ]; then
    rm -rf "${XDG_CONFIG_HOME:-$HOME/.config}/$NAME" "${XDG_STATE_HOME:-$HOME/.local/state}/$NAME"
    echo "Removed the settings and unsaved drafts of $NAME."
  else
    echo "Kept ${XDG_CONFIG_HOME:-$HOME/.config}/$NAME (settings); --purge removes it."
  fi
}

do_install() {
  if ! check_all; then
    print_table
    echo
    detect_pm
    if [ -z "$PM" ]; then
      echo "No known package manager (apt-get, dnf, pacman, zypper) found. Install the prerequisites by hand,"
      echo "see $README_URL"
      exit 1
    fi
    echo "To install the missing packages, install.sh would run:"
    echo "  ${PKG_CMD[*]}"
    if ask "Install these now?"; then
      "${PKG_CMD[@]}" || echo "install.sh: the package install failed." >&2
    else
      echo "Not installed. To do it yourself, run:"
      echo "  ${PKG_CMD[*]}"
      offer_venv || exit 1
    fi
    if ! check_all; then
      if [ ! -x "$VENV/bin/python" ] && offer_venv && check_all; then :; else
        print_table
        echo "install.sh: PyQt5 still cannot be imported:" >&2
        "$PY" -c "import PyQt5.QtCore" 2>&1 | tail -n 1 >&2 || true
        exit 1
      fi
    fi
  fi
  print_table
  install -Dm0755 "$HERE/$NAME.py" "$BIN_DIR/$NAME"
  if [ "$PY" != python3 ]; then
    sed -i "1s|.*|#!$PY|" "$BIN_DIR/$NAME"
  fi
  mkdir -p "$APP_DIR"
  sed -e "s|^Exec=.*|Exec=$BIN_DIR/$NAME|" -e "s|^TryExec=.*|TryExec=$BIN_DIR/$NAME|" \
    "$HERE/$NAME.desktop" > "$APP_DIR/$NAME.desktop"
  chmod 0644 "$APP_DIR/$NAME.desktop"
  if command -v update-desktop-database >/dev/null 2>&1; then update-desktop-database "$APP_DIR" >/dev/null 2>&1 || true; fi
  echo
  echo "Installed $BIN_DIR/$NAME (Python: $PY) and the menu entry \"NestOr questions\"."
  case ":$PATH:" in
    *":$BIN_DIR:"*) ;;
    *) echo "Note: $BIN_DIR is not on your PATH. The menu entry works; for the terminal, log out and in, or add it." ;;
  esac
  echo "Start: $NAME <project folder>   (later runs without an argument open the last one)"
}

case "$mode" in
  check) do_check ;;
  uninstall) do_uninstall ;;
  install) do_install ;;
esac
