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
ip rule add fwmark 0x5645 table 104
ip route add local 0.0.0.0/0 dev lo table 104
nft -f - <<'NFT'
table ip veyra {
 chain lan {
  type filter hook prerouting priority mangle; policy accept;
  iifname "lan0" ip daddr 192.0.2.1 meta l4proto { tcp, udp } counter tproxy to 10.77.0.1:12345 meta mark set 0x5645 accept
 }
}
NFT
VEYRA_TPROXY_BIND=10.77.0.1 VEYRA_TEST_CLIENT="$client" python3 scripts/loopback.py
nft list chain ip veyra lan
LAB
