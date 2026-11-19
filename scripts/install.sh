#!/usr/bin/env bash
# Installs the E-ink Desk Pager on a Raspberry Pi (Raspberry Pi OS or DietPi).
#
#   curl -fsSL https://raw.githubusercontent.com/vipulgupta2048/eink-desk-pager/main/scripts/install.sh | bash
#
# or from a checkout of the repo:
#
#   ./scripts/install.sh --from-source
#
# Safe to run again. It won't overwrite your config, it just fixes whatever
# is missing and restarts the service.
#
# Options:
#   --user <name>    who the pager runs as (default: you, or "pager" when run as root)
#   --from-source    install from this checkout instead of npm
#   --no-service     skip the systemd unit
#   --nodesource     install Node 22 from NodeSource even if apt's Node is fine
#   -h, --help       this text

set -euo pipefail

REPO_RAW="https://raw.githubusercontent.com/vipulgupta2048/eink-desk-pager/main"
# Until the package is on npm, install straight from the GitHub tarball (no git
# needed on the Pi). Set DESKPAGER_PKG=eink-desk-pager to use npm instead.
PKG="${DESKPAGER_PKG:-https://github.com/vipulgupta2048/eink-desk-pager/archive/refs/heads/main.tar.gz}"
NODE_MIN=20
NODE_SOURCE_MAJOR=22

TARGET_USER=""
FROM_SOURCE=0
WITH_SERVICE=1
FORCE_NODESOURCE=0
NEEDS_REBOOT=0
NEW_TOKEN=""

if [ -t 1 ]; then
  BOLD=$'\e[1m' DIM=$'\e[2m' GREEN=$'\e[32m' YELLOW=$'\e[33m' RED=$'\e[31m' RESET=$'\e[0m'
else
  BOLD="" DIM="" GREEN="" YELLOW="" RED="" RESET=""
fi

say() { printf '%s==>%s %s\n' "$BOLD" "$RESET" "$*"; }
ok() { printf '  %sok%s  %s\n' "$GREEN" "$RESET" "$*"; }
warn() { printf '  %s!!%s  %s\n' "$YELLOW" "$RESET" "$*"; }
die() {
  printf '%serror:%s %s\n' "$RED" "$RESET" "$*" >&2
  exit 1
}

usage() {
  if [ -f "${BASH_SOURCE[0]:-}" ]; then
    sed -n '2,/^$/s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"
  else
    echo "see the top of $REPO_RAW/scripts/install.sh"
  fi
  exit 0
}

while [ $# -gt 0 ]; do
  case "$1" in
    --user)
      [ $# -ge 2 ] || die "--user needs a name"
      TARGET_USER="$2"
      shift 2
      ;;
    --user=*)
      TARGET_USER="${1#*=}"
      shift
      ;;
    --from-source) FROM_SOURCE=1 && shift ;;
    --no-service) WITH_SERVICE=0 && shift ;;
    --nodesource) FORCE_NODESOURCE=1 && shift ;;
    -h | --help) usage ;;
    *) die "unknown option: $1 (try --help)" ;;
  esac
done

[ "$(uname -s)" = "Linux" ] || die "this installer is for the Pi (Linux). On a Mac, try: npm install -g eink-desk-pager"

if [ "$(id -u)" -eq 0 ]; then
  SUDO=""
else
  command -v sudo >/dev/null || die "run this as root, or install sudo"
  SUDO="sudo"
fi

# Who the pager runs as. Root running the script (cloud-init, DietPi) gets
# a dedicated "pager" user unless told otherwise.
if [ -z "$TARGET_USER" ]; then
  if [ "$(id -u)" -ne 0 ]; then
    TARGET_USER="$(id -un)"
  elif [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ]; then
    TARGET_USER="$SUDO_USER"
  else
    TARGET_USER="pager"
  fi
fi
[ "$TARGET_USER" != "root" ] || die "please don't run the pager as root; pass --user <name>"

# When piped from curl there is no checkout, so BASH_SOURCE points nowhere.
SCRIPT_DIR=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi
REPO_DIR=""
if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/../package.json" ] && grep -q "\"name\": \"$PKG\"" "$SCRIPT_DIR/../package.json"; then
  REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
fi
if [ "$FROM_SOURCE" -eq 1 ] && [ -z "$REPO_DIR" ]; then
  die "--from-source only works when you run the script from a checkout of the repo"
fi

APT_UPDATED=0
apt_install() {
  command -v apt-get >/dev/null || die "no apt-get here; install $* by hand and run me again"
  if [ "$APT_UPDATED" -eq 0 ]; then
    $SUDO apt-get update -qq
    APT_UPDATED=1
  fi
  $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@" >/dev/null
}

node_major() {
  command -v node >/dev/null || {
    echo 0
    return
  }
  node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0
}

# --- user -------------------------------------------------------------------

say "User: $TARGET_USER"
if ! id "$TARGET_USER" >/dev/null 2>&1; then
  $SUDO useradd --create-home --shell /bin/bash "$TARGET_USER"
  ok "created user $TARGET_USER (set a password with: sudo passwd $TARGET_USER)"
fi
TARGET_HOME="$(getent passwd "$TARGET_USER" | cut -d: -f6)"
TARGET_GROUP="$(id -gn "$TARGET_USER")"

# SPI and GPIO devices belong to these groups on Raspberry Pi OS.
for group in spi gpio; do
  if getent group "$group" >/dev/null; then
    if id -nG "$TARGET_USER" | tr ' ' '\n' | grep -qx "$group"; then
      ok "in the $group group"
    else
      $SUDO usermod -aG "$group" "$TARGET_USER"
      ok "added to the $group group"
    fi
  fi
done

# --- SPI --------------------------------------------------------------------

say "SPI"
if [ -e /dev/spidev0.0 ]; then
  ok "already on (/dev/spidev0.0)"
elif command -v raspi-config >/dev/null; then
  $SUDO raspi-config nonint do_spi 0
  ok "turned on with raspi-config"
  [ -e /dev/spidev0.0 ] || NEEDS_REBOOT=1
else
  CONFIG_TXT=""
  for f in /boot/firmware/config.txt /boot/config.txt; do
    if [ -f "$f" ]; then
      CONFIG_TXT="$f"
      break
    fi
  done
  if [ -z "$CONFIG_TXT" ]; then
    warn "couldn't find config.txt; add dtparam=spi=on to it yourself"
  elif grep -Eq '^[[:space:]]*dtparam=spi=on' "$CONFIG_TXT"; then
    ok "already in $CONFIG_TXT, waiting for a reboot"
    NEEDS_REBOOT=1
  else
    echo "dtparam=spi=on" | $SUDO tee -a "$CONFIG_TXT" >/dev/null
    ok "added dtparam=spi=on to $CONFIG_TXT"
    NEEDS_REBOOT=1
  fi
fi

# --- Node -------------------------------------------------------------------

say "Node.js (need $NODE_MIN or newer)"
if [ "$(node_major)" -ge "$NODE_MIN" ] && [ "$FORCE_NODESOURCE" -eq 0 ]; then
  ok "node $(node -v) is already here"
else
  candidate=0
  if [ "$FORCE_NODESOURCE" -eq 0 ] && command -v apt-cache >/dev/null; then
    # Candidate looks like "20.19.2+dfsg-1+deb13u3"; we only want the 20.
    candidate="$(apt-cache policy nodejs 2>/dev/null | awk '/Candidate:/ { print $2 }' | sed -E 's/^[0-9]+://; s/[^0-9].*//')"
    case "$candidate" in '' | *[!0-9]*) candidate=0 ;; esac
  fi
  if [ "$candidate" -ge "$NODE_MIN" ]; then
    apt_install nodejs npm
    ok "installed node $(node -v) from apt"
  else
    # Debian Trixie has 20.x, Bookworm only has 18, so older systems land here.
    say "Using NodeSource for Node $NODE_SOURCE_MAJOR"
    apt_install curl ca-certificates
    curl -fsSL "https://deb.nodesource.com/setup_${NODE_SOURCE_MAJOR}.x" | $SUDO bash - >/dev/null
    APT_UPDATED=1
    apt_install nodejs
    ok "installed node $(node -v) from NodeSource"
  fi
fi
command -v npm >/dev/null || apt_install npm

# --- pinctrl ----------------------------------------------------------------

say "GPIO (pinctrl)"
if command -v pinctrl >/dev/null; then
  ok "pinctrl is here"
elif command -v apt-cache >/dev/null && apt-cache show raspi-utils >/dev/null 2>&1; then
  apt_install raspi-utils
  ok "installed raspi-utils"
else
  warn "no pinctrl and no raspi-utils package; the e-paper display needs it"
  warn "the pager will still run with --display png"
fi

# --- deskpager --------------------------------------------------------------

say "deskpager"
if [ "$FROM_SOURCE" -eq 1 ]; then
  # Pack first so the global install is a real copy, not a symlink back into
  # your home directory (which the service can't read once it's locked down).
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  tarball="$(cd "$REPO_DIR" && npm pack --silent --pack-destination "$tmp" | tail -n 1)"
  $SUDO npm install -g --no-audit --no-fund "$tmp/$tarball" >/dev/null
  ok "installed from $REPO_DIR"
else
  $SUDO npm install -g --no-audit --no-fund "$PKG" >/dev/null
  ok "installed deskpager from $PKG"
fi
DESKPAGER_BIN="$(command -v deskpager || true)"
[ -n "$DESKPAGER_BIN" ] || die "deskpager isn't on PATH after installing; check: npm prefix -g"
ok "$("$DESKPAGER_BIN" --version) at $DESKPAGER_BIN"

# --- config -----------------------------------------------------------------

say "Config"
CONFIG_DIR="$TARGET_HOME/.config/deskpager"
CONFIG_FILE="$CONFIG_DIR/config.json"
as_user() {
  if [ "$(id -un)" = "$TARGET_USER" ]; then
    "$@"
  elif [ "$(id -u)" -eq 0 ]; then
    runuser -u "$TARGET_USER" -- "$@"
  else
    sudo -u "$TARGET_USER" "$@"
  fi
}

if [ -f "$CONFIG_FILE" ]; then
  ok "keeping $CONFIG_FILE"
else
  if command -v openssl >/dev/null; then
    NEW_TOKEN="$(openssl rand -hex 16)"
  else
    NEW_TOKEN="$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')"
  fi
  as_user mkdir -p "$CONFIG_DIR"
  as_user tee "$CONFIG_FILE" >/dev/null <<JSON
{
  "token": "$NEW_TOKEN",
  "display": {
    "type": "waveshare-2in13-v4",
    "rotate": false
  }
}
JSON
  as_user chmod 600 "$CONFIG_FILE"
  ok "wrote $CONFIG_FILE"
fi

# --- service ----------------------------------------------------------------

if [ "$WITH_SERVICE" -eq 1 ] && command -v systemctl >/dev/null; then
  say "systemd service"
  unit_src=""
  for f in "${REPO_DIR:+$REPO_DIR/scripts/deskpager.service}" "$(npm root -g)/$PKG/scripts/deskpager.service"; do
    if [ -n "$f" ] && [ -f "$f" ]; then
      unit_src="$f"
      break
    fi
  done
  unit="$(mktemp)"
  if [ -n "$unit_src" ]; then
    cp "$unit_src" "$unit"
  else
    curl -fsSL "$REPO_RAW/scripts/deskpager.service" -o "$unit"
  fi
  # The unit ships with User=pager and /usr/local/bin; swap in the real ones.
  sed -i \
    -e "s|^User=.*|User=$TARGET_USER|" \
    -e "s|^Group=.*|Group=$TARGET_GROUP|" \
    -e "s|/usr/local/bin/deskpager|$DESKPAGER_BIN|" \
    "$unit"
  $SUDO install -m 644 "$unit" /etc/systemd/system/deskpager.service
  rm -f "$unit"
  $SUDO systemctl daemon-reload
  $SUDO systemctl enable deskpager.service >/dev/null 2>&1
  if [ "$NEEDS_REBOOT" -eq 1 ]; then
    ok "enabled; it starts after the reboot"
  else
    $SUDO systemctl restart deskpager.service
    ok "running (logs: journalctl -u deskpager -f)"
  fi
fi

# --- done -------------------------------------------------------------------

HOST="$(hostname).local"
echo
say "${GREEN}All set.${RESET}"
echo
if [ -n "$NEW_TOKEN" ]; then
  echo "  Your token:  ${BOLD}$NEW_TOKEN${RESET}"
  echo "  ${DIM}(it's in $CONFIG_FILE if you lose it)${RESET}"
  TOKEN_HINT="$NEW_TOKEN"
else
  TOKEN_HINT="<your token from $CONFIG_FILE>"
fi
echo
echo "  Watch the screen:  http://$HOST:8080/?token=$TOKEN_HINT"
echo
echo "  Send something from your laptop:"
echo "    npm install -g $PKG"
echo "    deskpager send \"lunch?\" -t \"Ana\" --to http://$HOST:8080 --token $TOKEN_HINT"
echo
echo "  Check the wiring and setup:  deskpager doctor"
if [ "$NEEDS_REBOOT" -eq 1 ]; then
  echo
  echo "  ${YELLOW}SPI was just turned on, so reboot once:${RESET} sudo reboot"
fi
