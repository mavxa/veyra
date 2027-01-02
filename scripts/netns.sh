#!/usr/bin/env bash
# Isolated test only. All network changes disappear with the two namespaces.
set -euo pipefail
exec unshare --user --map-root-user --net --mount -- bash -eu <<'LAB'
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
# Separate upstream: the same IP must route differently based on HTTP Host.
unshare --net sleep 60 &
wan=$!
trap 'kill "$client" "$wan" 2>/dev/null || true' EXIT
sleep .1
ip link add uplink type veth peer name upstream
ip link set upstream netns "$wan"
ip addr add 198.51.100.1/24 dev uplink
ip link set uplink up
nsenter -t "$wan" -n ip addr add 198.51.100.2/24 dev upstream
nsenter -t "$wan" -n ip link set upstream up
nsenter -t "$wan" -n python3 -m http.server 8081 --bind 198.51.100.2 --directory "$VEYRA_RUN" &
http=$!
# Both uplinks serve the same destination. Only the secondary has /bound.
unshare --net sleep 60 &
second=$!
trap 'kill "$client" "$wan" "$http" "$second" 2>/dev/null || true' EXIT
sleep .1
ip link add alternate type veth peer name upstream2
ip link set upstream2 netns "$second"
ip addr add 198.51.100.3/24 dev alternate metric 100
ip link set alternate up
nsenter -t "$second" -n ip addr add 198.51.100.2/24 dev upstream2
nsenter -t "$second" -n ip link set upstream2 up
mkdir "$VEYRA_RUN/secondary"
echo alternate >"$VEYRA_RUN/secondary/bound"
nsenter -t "$second" -n python3 -m http.server 8081 --bind 198.51.100.2 --directory "$VEYRA_RUN/secondary" &
http2=$!
nsenter -t "$second" -n ip addr add 198.51.100.4/32 dev upstream2
nsenter -t "$second" -n python3 -c '
import socket
with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
    sock.bind(("198.51.100.4", 9998))
    data, peer = sock.recvfrom(1024)
    assert peer[0] == "198.51.100.3", peer
    sock.sendto(data, peer)
' &
udp=$!
trap 'kill "$client" "$wan" "$http" "$second" "$http2" "$udp" 2>/dev/null || true' EXIT
# Both upstreams share an address, so accept replies on the secondary path.
sysctl -qw net.ipv4.conf.alternate.rp_filter=2
# Ignore the TProxy destination mark during reverse path checks in this lab.
sysctl -qw net.ipv4.conf.all.src_valid_mark=0
# Routed game traffic must keep the original client address even without Xray.
sysctl -qw net.ipv4.ip_forward=1
nsenter -t "$wan" -n ip route add 10.77.0.0/24 via 198.51.100.1
nsenter -t "$wan" -n python3 -c '
import socket
with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
    sock.bind(("198.51.100.2", 30120))
    for _ in range(2):
        data, peer = sock.recvfrom(1024)
        assert peer[0] == "10.77.0.2", peer
        sock.sendto(data, peer)
' &
game=$!
trap 'kill "$client" "$wan" "$http" "$second" "$http2" "$udp" "$game" 2>/dev/null || true' EXIT
export PATH="$PWD/backend/target/debug:$VEYRA_RUN:$PATH"
printf '%s\n' '#!/bin/sh' 'case "$3" in veyra.main.hybrid|veyra.main.fail_closed) echo 1;; esac' >"$VEYRA_RUN/uci"
chmod +x "$VEYRA_RUN/uci"
echo '{"routing":{"rules":[{"domain":["domain:video.example"]},{"ip":["192.0.2.1/32","2001:db8::1","198.51.100.4/30"]}]}}' >"$VEYRA_RUN/active.json"
packages/network up
# Simulate a separate fw4 table replacement and LAN carrier loss.
nft add table inet fw4
nft delete table inet fw4
nft add table inet fw4
ip link set lan0 down
ip link set lan0 up
ip -6 addr replace fd77::1/64 dev lan0 nodad
packages/network renew
echo active > "$VEYRA_RUN/health"
backend/target/debug/veyra metrics | grep -q '"mode":"active"'
dnsmasq --no-daemon --conf-file=/dev/null --no-resolv --no-hosts --bind-interfaces --listen-address=10.77.0.1 --address=/veyra.test/192.0.2.77 --user=root --group=root &
dns=$!
sleep .3
for mode in +tcp +notcp;do
 test "$(peer dig @192.0.2.1 veyra.test A "$mode" +time=2 +tries=1 +short)" = 192.0.2.77
done
kill "$dns"
# Private resolver fixtures, only in the mount namespace created by unshare.
echo 'hosts: files' >"$VEYRA_RUN/nsswitch"
echo '1.1.1.1 failed.example.org' >"$VEYRA_RUN/hosts"
mount --bind "$VEYRA_RUN/nsswitch" /etc/nsswitch.conf
mount --bind "$VEYRA_RUN/hosts" /etc/hosts
echo DNS redirect OK
VEYRA_TEST_NS=$(readlink /proc/self/ns/net) VEYRA_TEST_CLIENT="$client" python3 scripts/loopback.py
if command -v sing-box >/dev/null; then
  echo 'nameserver 10.77.0.1' >"$VEYRA_RUN/resolv"
  mount --bind "$VEYRA_RUN/resolv" /etc/resolv.conf
  dnsmasq --no-daemon --conf-file=/dev/null --no-resolv --no-hosts --bind-interfaces \
    --listen-address=10.77.0.1,fd77::1 --address=/proxy.test/198.51.100.2 \
    --address=/veyra.test/192.0.2.77 --user=root --group=root &
  dns=$!
  sleep .3
fi
VEYRA_TEST_NS=$(readlink /proc/self/ns/net) VEYRA_TEST_CLIENT="$client" VEYRA_TEST_WAN="$wan" python3 scripts/tunnel-test.py
if command -v sing-box >/dev/null; then kill "$dns"; fi
packages/network block
for target in '192.0.2.1' '[2001:db8::1]'; do
 if peer curl -q --noproxy '*' -s --max-time 1 "http://$target/";then exit 1;fi
done
test "$(nft list chain inet veyra proxy |grep -Ec 'counter packets [1-9][0-9]* bytes [0-9]+ drop')" = 2
echo 'Expired lease blocked IPv4 and IPv6 web packets'
peer python3 -c '
import socket
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
s.settimeout(2)
s.sendto(b"direct", ("198.51.100.2",30120))
assert s.recv(64)==b"direct"
print("Direct UDP after Xray exit OK")
'
peer curl -q --noproxy '*' -s --max-time 1 http://192.0.2.1/ && exit 1
nft list chain inet veyra proxy
packages/network down
! nft list table inet veyra 2>/dev/null
rm -rf "$VEYRA_RUN"
LAB
