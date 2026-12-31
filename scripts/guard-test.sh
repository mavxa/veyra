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
# Exercise the real guard and nft rules. Model guard-result exhausting its
# lock retries immediately so this test can drive the timeout deterministically.
export VEYRA_DIR="$VEYRA_RUN"
ln -s "$PWD/packages/network" "$VEYRA_RUN/network"
sed 's|/usr/bin/veyra guard-result|"$VEYRA_RUN/veyra" guard-result|' packages/guard >"$VEYRA_RUN/guard"
cat >"$VEYRA_RUN/veyra" <<'CLI'
#!/bin/sh
set -eu
[ "$1" = guard-result ]
cd "$VEYRA_RUN"
input=$(cat)
token=$(cat routing.pending)
case "$input" in
 "{\"token\":\"$token\",\"ok\":false}") result=false;;
 "{\"token\":\"$token\",\"ok\":true}") result=true;;
 *) exit 1;;
esac
echo "$token $result" >>results
exec 8<"$VEYRA_DIR"
flock -n 8 || exit 1
rm routing.pending
CLI
chmod +x "$VEYRA_RUN/guard" "$VEYRA_RUN/veyra"
exec 3<>"$VEYRA_RUN/ready" 4<>"$VEYRA_RUN/tick"
"$VEYRA_RUN/guard" &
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
denied(){
 if [ "${CLOSED:-0}" = 1 ];then
  test "$(cat "$VEYRA_RUN/health")" = blocked
  nft list chain inet veyra proxy |grep -q drop
  if nft list set inet veyra live |grep -q lan0;then exit 1;fi
 else
  test "$(cat "$VEYRA_RUN/health")" = bypass
  if nft list table inet veyra 2>/dev/null;then exit 1;fi
 fi
}
# A subsequent successful HTTPS request cannot confirm a rejected pool,
# even when the first two attempts to roll it back hit a busy catalog.
exec 5<"$VEYRA_DIR"
flock -n 5
echo 101 >"$VEYRA_RUN/routing.pending"
touch "$VEYRA_RUN/fail"
cycle
cycle
denied
rm "$VEYRA_RUN/fail"
if [ "${CLOSED:-0}" = 1 ];then
 cycle
else
 # The pending rejection must survive a guard respawn.
 kill "$pid"
 echo stop >&4
 wait "$pid"
 "$VEYRA_RUN/guard" 5<&- &
 pid=$!
 read -rt 4 <&3
fi
denied
flock -u 5
cycle
test "$(cat "$VEYRA_RUN/results")" = "$(printf '101 false\n101 false\n101 false')"
test ! -e "$VEYRA_RUN/routing.pending"
test "$(cat "$VEYRA_RUN/health")" = active
# Fail network up in open mode and renew in closed mode. Keep existing
# deny rules installed while the interface is missing.
flock -n 5
echo 102 >"$VEYRA_RUN/routing.pending"
if [ "${CLOSED:-0}" != 1 ];then nft delete table inet veyra;fi
ip link del lan0
cycle
denied
ip link add lan0 type dummy
ip link set lan0 up
ip addr add 10.77.0.1/24 dev lan0
flock -u 5
cycle
test "$(tail -2 "$VEYRA_RUN/results")" = "$(printf '102 false\n102 false')"
test "$(cat "$VEYRA_RUN/health")" = active
# If another writer replaces the token while busy, only test the new one.
flock -n 5
echo 103 >"$VEYRA_RUN/routing.pending"
touch "$VEYRA_RUN/fail"
cycle
cycle
denied
echo 104 >"$VEYRA_RUN/routing.pending"
rm "$VEYRA_RUN/fail"
flock -u 5
cycle
test "$(tail -2 "$VEYRA_RUN/results")" = "$(printf '103 false\n104 true')"
test "$(cat "$VEYRA_RUN/health")" = active
echo 'Guard retried rejected generations after lock contention and respected a new token'
touch "$VEYRA_RUN/fail"
cycle
test "$(cat "$VEYRA_RUN/health")" = checking
cycle
denied
if [ "${CLOSED:-0}" = 1 ];then
 rm "$VEYRA_RUN/fail"
 cycle
 test "$(cat "$VEYRA_RUN/health")" = active
 nft list set inet veyra live |grep -q lan0
 echo 'Closed policy blocked traffic and recovered'
 exit
fi
if ip rule show |grep -q 22085;then exit 1;fi
echo 'Guard recovered nft and LAN, then released routing after two failed probes'
LAB
