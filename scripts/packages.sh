#!/usr/bin/env bash
set -euo pipefail
: "${STAGING_DIR_HOST:?OpenWrt SDK host tools required}"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p dist
version=$(cat packages/VERSION)
[[ "$version" =~ ^[0-9.]+_alpha[0-9]+-r[0-9]+$ ]]
package(){
 local name=$1 arch=$2 depends=$3
 install -Dm644 LICENSE "$root/$arch/usr/share/licenses/$name/LICENSE"
 "$STAGING_DIR_HOST/bin/fakeroot" -- bash -c 'chown -R 0:0 "$1" && shift && exec "$@"' _ "$root/$arch" "$STAGING_DIR_HOST/bin/apk" mkpkg --files "$root/$arch" --info "name:$name" --info "version:$version" --info "arch:$arch" --info "license:MIT" --info "depends:$depends" --info "description:Veyra proxy manager" --output "dist/$name-$version.$arch.apk"
}
for cpu in x86_64 aarch64; do
 arch=$cpu
 if [[ $cpu == aarch64 ]];then arch=aarch64_cortex-a53;fi
 install -Dm755 "backend/target/$cpu-unknown-linux-musl/release/veyra" "$root/$arch/usr/bin/veyra"
 install -Dm755 packages/veyra.init "$root/$arch/etc/init.d/veyra"
 install -Dm755 packages/network packages/geodata packages/trial packages/guard packages/watchdog packages/restore-choice packages/resolver packages/stable packages/probe packages/rank.jq -t "$root/$arch/usr/libexec/veyra"
 package veyra "$arch" "curl ca-bundle xray-core jq"
done
luci="$root/noarch"
install -Dm755 packages/monitor "$luci/usr/libexec/veyra/monitor"
install -Dm755 packages/settings "$luci/usr/libexec/veyra/settings"
install -Dm755 packages/import-podkop "$luci/usr/libexec/veyra/import-podkop"
install -Dm755 packages/rpc "$luci/usr/libexec/rpcd/veyra"
install -Dm644 packages/acl.json "$luci/usr/share/rpcd/acl.d/luci-app-veyra.json"
install -Dm644 packages/menu.json "$luci/usr/share/luci/menu.d/luci-app-veyra.json"
view="$luci/www/luci-static/resources/view/veyra.js"
install -Dm644 packages/view.js "$view"
sed -i "s/?v=REVISION/?v=${version##*-r}/g" "$view"
install -Dm644 frontend/dist/app.{js,css} -t "$luci/www/luci-static/resources/veyra"
install -Dm644 frontend/node_modules/flag-icons/flags/4x3/*.svg frontend/node_modules/flag-icons/LICENSE -t "$luci/www/luci-static/resources/veyra/flags"
package luci-app-veyra noarch "luci-base rpcd veyra jq"
