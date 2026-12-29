#!/bin/sh
# On OpenWrt, pass two trusted release directories (r43 and r44 or newer).
# Clone only package metadata into tmpfs. Never start a service or touch live rules.
set -eu
umask 077
[ "$#" -eq 2 ]
[ "$(cat /etc/apk/arch)" = aarch64_cortex-a53 ]
[ "$(df -Pk /tmp | awk 'END {print $4}')" -gt 32768 ]
lab=$(mktemp -d /tmp/veyra-upgrade.XXXXXX)
trap 'rm -rf "$lab"' EXIT
root="$lab/root"
mkdir -p "$root/lib/apk/db" "$root/etc/apk"
cp /lib/apk/db/installed "$root/lib/apk/db/"
cp /etc/apk/world /etc/apk/arch "$root/etc/apk/"
export VEYRA_DIR="$lab/state" VEYRA_RUN="$lab/run" TMPDIR="$lab"
bin="$root/usr/bin/veyra"
install_pair() {
  (
    cd "$1"
    set -- ./veyra-*.aarch64_cortex-a53.apk ./luci-app-veyra-*.noarch.apk
    [ "$#" -eq 2 ]
    for file do
      awk -v file="${file#./}" '$2==file {print}' SHA256SUMS >"$lab/hash"
      [ -s "$lab/hash" ]
      sha256sum -c "$lab/hash"
    done
    apk --root "$root" add --no-scripts --no-commit-hooks --no-network --allow-untrusted --force-non-repository --force-reinstall "$@"
    rev=${1##*-r}
    rev=${rev%%.*}
    case "$2" in *-r"$rev".noarch.apk) ;; *) exit 1;; esac
    grep -q "app.js?v=$rev'" "$root/www/luci-static/resources/view/veyra.js"
    [ -x "$bin" ]
  )
}
install_pair "$1"
echo '{"links":"trojan://synthetic@example.org:443"}' | "$bin" add >/dev/null
echo '{"routes":{"proxy":["test.example.org"]}}' | "$bin" routes >/dev/null
"$bin" check >/dev/null
cp "$VEYRA_DIR/catalog.json" "$lab/baseline"
install_pair "$2"
cmp "$VEYRA_DIR/catalog.json" "$lab/baseline"
"$bin" check >/dev/null
jq -cn '{routes:{lists:[range(129)|{name:("list-"+tostring),proxy:["test.example.org"],networks:[]}]}}' | "$bin" routes >/dev/null
"$bin" check >/dev/null
cp "$VEYRA_DIR/catalog.json" "$lab/expanded"
install_pair "$1"
if "$bin" check >"$lab/result";then
  echo "Old build accepts expanded catalog"
else
  jq -e '.error=="route limit"' "$lab/result" >/dev/null
  echo "Old build requires the pre-upgrade catalog"
fi
cp "$lab/baseline" "$VEYRA_DIR/catalog.json"
"$bin" check >/dev/null
install_pair "$2"
cp "$lab/expanded" "$VEYRA_DIR/catalog.json"
"$bin" check >/dev/null
"$bin" list | jq -e '(.routes.lists|length)==129' >/dev/null
echo "Upgrade, downgrade with snapshot and re-upgrade OK"
