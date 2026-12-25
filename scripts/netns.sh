#!/usr/bin/env bash
# Isolated test only. All network changes disappear with the two namespaces.
set -euo pipefail
exec unshare --user --map-root-user --net -- bash -eu <<'LAB'
ip link set lo up
unshare --net sleep 60 &
client=$!
trap 'kill "$client" 2>/dev/null || true' EXIT
for i in {1..50};do
  [[ $(readlink "/proc/$client/ns/net") != "$(readlink /proc/self/ns/net)" ]] && break
  sleep .02
done
[[ $(readlink "/proc/$client/ns/net") != "$(readlink /proc/self/ns/net)" ]]
ip link add lan0 type veth peer name client0
ip link set client0 netns "$client"
ip addr add 10.77.0.1/24 dev lan0
ip link set lan0 up
peer(){ nsenter -t "$client" -n -- "$@"; }
peer ip addr add 10.77.0.2/24 dev client0
peer ip link set client0 up
peer ip route add default via 10.77.0.1
ip addr add 1.1.1.1/32 dev lo
ip -6 addr add fd77::1/64 dev lan0 nodad
peer ip -6 addr add fd77::2/64 dev client0 nodad
peer ip -6 route add default via fd77::1
export VEYRA_RUN=$(mktemp -d) VEYRA_LAN=lan0 VEYRA_TPROXY_BIND=10.77.0.1 VEYRA_TPROXY6=fd77::1 VEYRA_DNS=1
packages/network up
packages/network renew
VEYRA_TEST_CLIENT="$client" python3 scripts/loopback.py
peer curl -q --noproxy '*' -s --max-time 1 http://192.0.2.1/ && exit 1
nft list chain inet veyra proxy
packages/network down
! nft list table inet veyra 2>/dev/null
rm -rf "$VEYRA_RUN"
LAB
