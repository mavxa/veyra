#!/usr/bin/env bash
set -euo pipefail
: "${STAGING_DIR_HOST:?OpenWrt SDK host tools required}"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
out=${DIST_DIR:-dist}
mkdir -p "$out"
version=$(cat packages/VERSION)
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(_beta[0-9]+)?-r[0-9]+$ ]]
# opkg expects a gzip-compressed tar containing two nested tarballs.
ipk(){
 local name=$1 arch=$2 data=$3 depends=$4 description=$5
 local version=${version/_beta/\~beta}
 local bundle="$root/ipk-$name-$arch"
 mkdir -p "$bundle/meta"
 printf '2.0\n' >"$bundle/debian-binary"
 cat >"$bundle/meta/control" <<CONTROL
Package: $name
Version: $version
Architecture: $arch
Maintainer: mavxa
Section: net
License: MIT
Depends: $depends
Description: $description
CONTROL
 local taropts=(--format=gnu --owner=0 --group=0 --numeric-owner --sort=name --mtime="@${SOURCE_DATE_EPOCH:-0}")
 tar "${taropts[@]}" -C "$bundle/meta" -czf "$bundle/control.tar.gz" ./control
 tar "${taropts[@]}" -C "$data" -czf "$bundle/data.tar.gz" .
 tar "${taropts[@]}" -C "$bundle" -czf "$out/${name}_${version}_${arch}.ipk" ./debian-binary ./control.tar.gz ./data.tar.gz
}
package(){
 local name=$1 arch=$2 depends=$3
 install -Dm644 LICENSE "$root/$arch/usr/share/licenses/$name/LICENSE"
 "$STAGING_DIR_HOST/bin/fakeroot" -- bash -c 'chown -R 0:0 "$1" && shift && exec "$@"' _ "$root/$arch" "$STAGING_DIR_HOST/bin/apk" mkpkg --files "$root/$arch" --info "name:$name" --info "version:$version" --info "arch:$arch" --info "license:MIT" --info "depends:$depends" --info "description:Veyra proxy manager" --output "$out/$name-$version.$arch.apk"
 local ipkarch=$arch
 if [[ $arch == noarch ]]; then ipkarch=all; fi
 ipk "$name" "$ipkarch" "$root/$arch" "${depends// /, }" "Veyra for OpenWrt"
}
cpus=(x86_64 aarch64)
if [[ ${BUILD_MIPSEL:-0} == 1 ]]; then cpus+=(mipsel); fi
for cpu in "${cpus[@]}"; do
 arch=$cpu
 if [[ $cpu == mipsel ]]; then arch=mipsel_24kc; fi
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
sed -i "s/?v=REVISION/?v=${version}/g" "$view"
install -Dm644 frontend/dist/app.{js,css} -t "$luci/www/luci-static/resources/veyra"
install -Dm644 frontend/node_modules/flag-icons/flags/4x3/*.svg frontend/node_modules/flag-icons/LICENSE -t "$luci/www/luci-static/resources/veyra/flags"
package luci-app-veyra noarch "luci-base rpcd veyra jq"


# Entware uses /opt, different architecture identifiers and no LuCI/procd.
entware(){
 local cpu=$1 arch=$2
 local data="$root/entware-$arch"
 install -Dm755 "backend/target/$cpu-unknown-linux-musl/release/veyra" "$data/opt/libexec/veyra/veyra"
 install -Dm755 packages/entware.sh "$data/opt/bin/veyra"
 install -Dm644 LICENSE "$data/opt/share/licenses/veyra-entware/LICENSE"
 ipk veyra-entware "$arch" "$data" "xray-core, ca-bundle, curl" "Experimental Veyra CLI for KeeneticOS with Entware (untested)"
}
entware aarch64 aarch64-3.10
if [[ ${BUILD_MIPSEL:-0} == 1 ]]; then
 entware mipsel mipsel-3.4
fi
