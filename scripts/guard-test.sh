#!/usr/bin/env bash
set -eu
exec unshare -Urn bash -eu <<'LAB'
export VEYRA_RUN=$(mktemp -d) VEYRA_LAN=lan0 VEYRA_TPROXY_BIND=10.77.0.1
trap 'rm -rf "$VEYRA_RUN"' EXIT
ip link add lan0 type dummy
ip link set lan0 up
ip addr add 10.77.0.1/24 dev lan0
export PATH="$VEYRA_RUN:$PATH"
printf "#!/bin/sh\nexit 1\n" >"$VEYRA_RUN/uci"
chmod +x "$VEYRA_RUN/uci"
cat >"$VEYRA_RUN/curl" <<'PROBE'
#!/bin/sh
case "$*" in *socks5h://127.0.0.1:10808*) ;; *) exit 1;;esac
if [ -e "$VEYRA_RUN/fail" ];then exit 1;fi
echo 204
PROBE
chmod +x "$VEYRA_RUN/curl"
# Advance exactly one guard cycle per signal, without wall-clock sleeps.
mkfifo "$VEYRA_RUN/tick" "$VEYRA_RUN/ready"
cat >"$VEYRA_RUN/sleep" <<'CLOCK'
#!/bin/sh
echo ready >"$VEYRA_RUN/ready"
read -r tick <"$VEYRA_RUN/tick"
CLOCK
chmod +x "$VEYRA_RUN/sleep"
exec 3<>"$VEYRA_RUN/ready" 4<>"$VEYRA_RUN/tick"
packages/guard &
pid=$!
trap 'kill "$pid" 2>/dev/null || :; echo stop >&4; wait "$pid" || :; rm -rf "$VEYRA_RUN"' EXIT
cycle(){ echo go >&4; read -rt 4 <&3; }
read -rt 4 <&3
test "$(cat "$VEYRA_RUN/health")" = active
nft list table inet veyra >/dev/null
nft delete table inet veyra
cycle
nft list table inet veyra >/dev/null
test "$(ip rule show | grep -c 22085)" = 1
ip link del lan0
cycle
test "$(cat "$VEYRA_RUN/health")" = bypass
if nft list table inet veyra 2>/dev/null;then exit 1;fi
ip link add lan0 type dummy
ip link set lan0 up
ip addr add 10.77.0.1/24 dev lan0
cycle
test "$(cat "$VEYRA_RUN/health")" = active
nft list table inet veyra >/dev/null
if [ "${CLOSED:-0}" = 1 ];then
 printf '%s\n' '#!/bin/sh' 'test "$3" = veyra.main.fail_closed && echo 1' >"$VEYRA_RUN/uci"
 nft delete table inet veyra
 cycle
fi
touch "$VEYRA_RUN/fail"
cycle
test "$(cat "$VEYRA_RUN/health")" = checking
cycle
if [ "${CLOSED:-0}" = 1 ];then
 test "$(cat "$VEYRA_RUN/health")" = blocked
 nft list chain inet veyra proxy |grep -q drop
 if nft list set inet veyra live |grep -q lan0;then exit 1;fi
 rm "$VEYRA_RUN/fail"
 cycle
 test "$(cat "$VEYRA_RUN/health")" = active
 nft list set inet veyra live |grep -q lan0
 echo 'Closed policy blocked traffic and recovered'
 exit
fi
test "$(cat "$VEYRA_RUN/health")" = bypass
if nft list table inet veyra 2>/dev/null;then exit 1;fi
if ip rule show |grep -q 22085;then exit 1;fi
echo 'Guard recovered nft and LAN, then released routing after two failed probes'
LAB
