#!/usr/bin/env bash
set -euo pipefail
: "${STAGING_DIR_HOST:?OpenWrt SDK host tools required}"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p dist
package(){
 local name=$1 arch=$2 depends=$3
 install -Dm644 LICENSE "$root/$arch/usr/share/licenses/$name/LICENSE"
 "$STAGING_DIR_HOST/bin/fakeroot" -- bash -c 'chown -R 0:0 "$1" && shift && exec "$@"' _ "$root/$arch" "$STAGING_DIR_HOST/bin/apk" mkpkg --files "$root/$arch" --info "name:$name" --info "version:0.1.0_alpha1-r1" --info "arch:$arch" --info "license:MIT" --info "depends:$depends" --info "description:Veyra proxy manager" --output "dist/$name-0.1.0_alpha1-r1.$arch.apk"
}
for cpu in x86_64 aarch64; do
 arch=$cpu
 if [[ $cpu == aarch64 ]];then arch=aarch64_cortex-a53;fi
 install -Dm755 "backend/target/$cpu-unknown-linux-musl/release/veyra" "$root/$arch/usr/bin/veyra"
 install -Dm755 packages/veyra.init "$root/$arch/etc/init.d/veyra"
 package veyra "$arch" "curl ca-bundle xray-core"
done
