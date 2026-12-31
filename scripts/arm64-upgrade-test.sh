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
    partial=${2:-full}
    cd "$1"
    set -- ./veyra-*.aarch64_cortex-a53.apk ./luci-app-veyra-*.noarch.apk
    [ "$#" -eq 2 ]
    for file do
      awk -v file="${file#./}" '$2==file {print}' SHA256SUMS >"$lab/hash"
      [ -s "$lab/hash" ]
      sha256sum -c "$lab/hash"
    done
    if [ "$partial" = core ];then set -- "$1";fi
    apk --root "$root" add --no-scripts --no-commit-hooks --no-network --allow-untrusted --force-non-repository --force-reinstall "$@"
    [ "$partial" != core ] || exit 0
    version=${1#./veyra-}
    version=${version%.aarch64_cortex-a53.apk}
    [ "$2" = "./luci-app-veyra-$version.noarch.apk" ]
    case "$version" in
      *_alpha*) cache=${version##*-r} ;;
      *) cache=$version ;;
    esac
    grep -Fq "app.js?v=$cache'" "$root/www/luci-static/resources/view/veyra.js"
    [ -x "$bin" ]
  )
}
mkdir "$lab/bundle"
cp "$(dirname "$0")/rollback.sh" "$1"/veyra-*.aarch64_cortex-a53.apk "$1"/luci-app-veyra-*.noarch.apk "$lab/bundle/"
grep -E '(aarch64_cortex-a53|noarch)\.apk$' "$1/SHA256SUMS" >"$lab/bundle/packages.sha"
install_pair "$1"
echo '{"links":"trojan://synthetic@example.org:443"}' | "$bin" add >/dev/null
echo '{"routes":{"proxy":["test.example.org"]}}' | "$bin" routes >/dev/null
"$bin" check >/dev/null
cp "$VEYRA_DIR/catalog.json" "$lab/baseline"
# Model an interruption after only the core was replaced. No service is started.
view="$root/www/luci-static/resources/view/veyra.js"
sha256sum "$bin" "$view" >"$lab/old.sha"
install_pair "$2" core
sha256sum "$view" | grep -Fxq "$(tail -1 "$lab/old.sha")"
"$lab/bundle/rollback.sh" --check
install_pair "$1"
sha256sum -c "$lab/old.sha"
cmp "$VEYRA_DIR/catalog.json" "$lab/baseline"
"$bin" check >/dev/null
echo "Mixed package rollback OK"
install_pair "$2"
"$lab/bundle/rollback.sh" --check
cmp "$VEYRA_DIR/catalog.json" "$lab/baseline"
"$bin" check >/dev/null
jq -cn '{routes:{lists:[range(129)|{name:("list-"+tostring),proxy:["test.example.org"],networks:[]}]}}' | "$bin" routes >/dev/null
"$bin" check >/dev/null
cp "$VEYRA_DIR/catalog.json" "$lab/expanded"
if "$lab/bundle/rollback.sh" --check;then probe=compatible;else probe=incompatible;fi
cmp "$VEYRA_DIR/catalog.json" "$lab/expanded"
install_pair "$1"
if "$bin" check >"$lab/result";then
  [ "$probe" = compatible ]
  echo "Old build accepts expanded catalog"
else
  jq -e '.error=="route limit"' "$lab/result" >/dev/null
  [ "$probe" = incompatible ]
  echo "Old build requires the pre-upgrade catalog"
fi
cp "$lab/baseline" "$VEYRA_DIR/catalog.json"
"$bin" check >/dev/null
install_pair "$2"
cp "$lab/expanded" "$VEYRA_DIR/catalog.json"
"$bin" check >/dev/null
"$bin" list | jq -e '(.routes.lists|length)==129' >/dev/null
echo "Upgrade, downgrade with snapshot and re-upgrade OK"

# The previous release must reject a catalog that requires an unknown hop.
set -- "$1"/veyra-*.aarch64_cortex-a53.apk "$2"/veyra-*.aarch64_cortex-a53.apk
# Stable releases include the r72 required-hop check even when revisions restart at r1.
oldrev=72
newrev=72
case "$1" in *_alpha*) oldrev=${1##*-r} ;; esac
case "$2" in *_alpha*) newrev=${2##*-r} ;; esac
if [ "${oldrev%%.*}" -lt 72 ] && [ "${newrev%%.*}" -ge 72 ];then
 cp "$lab/baseline" "$VEYRA_DIR/catalog.json"
 echo '{"links":"socks5://example.org:1080"}' | "$bin" add >"$lab/nodes"
 jq -c '{id:.nodes[0].id,options:{via:.nodes[1].id}}' "$lab/nodes" | "$bin" transport >/dev/null
 "$bin" check >/dev/null
 cp "$VEYRA_DIR/catalog.json" "$lab/required-hop"
 if "$lab/bundle/rollback.sh" --check >/dev/null 2>&1;then echo 'Old build dropped required hop';exit 1;fi
 cmp "$lab/required-hop" "$VEYRA_DIR/catalog.json"
 jq -c '{id:.nodes[0].id,options:{}}' "$lab/nodes" | "$bin" transport >/dev/null
 "$lab/bundle/rollback.sh" --check
 echo "Downgrade blocked until required hop was explicitly cleared"
fi
