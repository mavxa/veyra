#!/usr/bin/env bash
# Download the pinned SDK only when the cached archive cannot be verified.
set -euo pipefail
file=openwrt-sdk-25.12.2-x86-64_gcc-14.3.0_musl.Linux-x86_64.tar.zst
sha=4abb32a6dd05f80c24fc1a487a94b1f5f0a5d4cd560ff3dd8c1bf77793a2d5dc
verify() { printf '%s  %s\n' "$sha" "$1" | sha256sum --check --status; }
if [[ ! -f sdk.zst ]] || ! verify sdk.zst; then
  tmp=$(mktemp ./sdk.zst.XXXXXX)
  trap 'rm -f "$tmp"' EXIT
  for mirror in downloads.openwrt.org mirrors.cicku.me/openwrt; do
    echo "Fetching SDK from $mirror"
    if curl --proto '=https' --proto-redir '=https' -fsSL --connect-timeout 10 \
      --speed-limit 65536 --speed-time 20 --max-time 180 \
      "https://$mirror/releases/25.12.2/targets/x86/64/$file" -o "$tmp" && verify "$tmp"; then
      mv "$tmp" sdk.zst
      break
    fi
    echo "SDK download or SHA256 check failed on $mirror" >&2
  done
fi
verify sdk.zst
echo "SDK SHA256 verified"
tar --zstd -xf sdk.zst --wildcards '*/staging_dir/host/bin/*' '*/staging_dir/host/lib/*'
