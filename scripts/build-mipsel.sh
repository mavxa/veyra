#!/usr/bin/env bash
# The tier-3 target needs rust-src and Cargo's unstable build-std flag.
set -euo pipefail
toolchain=openwrt-toolchain-24.10.5-ramips-mt7621_gcc-13.3.0_musl.Linux-x86_64.tar.zst
sha=28dab135db783d3f7ce27c4619a5eed74743d27c4d1244a40ced40df4c78110e
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
file=${MIPSEL_ARCHIVE:-"$work/$toolchain"}
if [[ ! -f "$file" ]]; then
 curl -fsSL --retry 3 --max-time 240 "https://downloads.openwrt.org/releases/24.10.5/targets/ramips/mt7621/$toolchain" -o "$file"
fi
printf '%s  %s\n' "$sha" "$file" | sha256sum --check
tar --zstd -C "$work" -xf "$file"
linker=("$work"/openwrt-toolchain-*/toolchain-*/bin/mipsel-openwrt-linux-musl-gcc)
test -x "${linker[0]}"
export CARGO_TARGET_MIPSEL_UNKNOWN_LINUX_MUSL_LINKER="${linker[0]}"
export STAGING_DIR=$(dirname "$(dirname "${linker[0]}")")
# musl std links -lunwind. This OpenWrt toolchain ships the GCC unwinder.
ln -s "$("${linker[0]}" -print-file-name=libgcc_eh.a)" "$work/libunwind.a"
export RUSTFLAGS="-C target-feature=+crt-static -C link-self-contained=no -L native=$work"
RUSTC_BOOTSTRAP=1 cargo build --locked -Zbuild-std=std,panic_abort --manifest-path backend/Cargo.toml --release --target mipsel-unknown-linux-musl
