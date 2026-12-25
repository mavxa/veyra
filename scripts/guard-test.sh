#!/usr/bin/env bash
set -eu
exec unshare -Urn bash -eu <<'LAB'
export VEYRA_RUN=$(mktemp -d) VEYRA_LAN=lan0 VEYRA_TPROXY_BIND=10.77.0.1
trap 'rm -rf "$VEYRA_RUN"' EXIT
ip link add lan0 type dummy
ip link set lan0 up
ip addr add 10.77.0.1/24 dev lan0
export PATH="$VEYRA_RUN:$PATH"
cat >"$VEYRA_RUN/curl" <<'PROBE'
#!/bin/sh
case "$*" in *socks5h://127.0.0.1:10808*) ;; *) exit 1;;esac
if [ -e "$VEYRA_RUN/fail" ];then exit 1;fi
touch "$VEYRA_RUN/fail"
echo 204
PROBE
chmod +x "$VEYRA_RUN/curl"
packages/guard &
pid=$!
sleep 1
test "$(cat "$VEYRA_RUN/health")" = active
nft list table inet veyra >/dev/null
sleep 21
test "$(cat "$VEYRA_RUN/health")" = bypass
if nft list table inet veyra 2>/dev/null;then exit 1;fi
if ip rule show |grep -q 22085;then exit 1;fi
kill "$pid"
wait "$pid"
echo 'Guard restored routing after two failed probes'
LAB
