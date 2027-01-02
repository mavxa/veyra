#!/bin/sh
set -eu
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export PATH="$d:$PATH" UCI_BATCH="$d/batch" VEYRA_RUN="$d" VEYRA_DIR="$d" VEYRA_CONFIG="$d/uci.config"
cat >"$d/uci" <<'STUB'
#!/bin/sh
case "$1" in
 changes) exit 0;;
 batch) cat >"$UCI_BATCH";;
 -q) case "$3" in
  veyra.main.interface) echo br-lan;;
  veyra.main.ipv4) echo 192.0.2.1;;
  *) exit 1;;
 esac;;
esac
STUB
chmod +x "$d/uci"
defaults=$(sh packages/settings settings)
echo "$defaults" | jq -e '.total >= .available and .available > 0 and (.storage|type=="number" and .>=0)' >/dev/null
echo "$defaults" | jq -e '.devices | type=="array" and all(.[]; .!="lo" and .!="br-lan")' >/dev/null
echo "$defaults" | jq -e '.health_minutes==3 and .sweep_minutes==5 and .hold_minutes==5 and .switch_percent==15 and .probe_timeout==4' >/dev/null
configure(){
 echo "$defaults" | jq "$1" | jq -c '{payload:tostring}' | sh packages/settings configure
}
configure '.health_minutes=2' | jq -e '.error' >/dev/null
configure '.probe_timeout="4"' | jq -e '.error' >/dev/null
configure '.switch_percent=0' | jq -e '.error' >/dev/null
test ! -e "$UCI_BATCH"
configure '.health_minutes=1 | .sweep_minutes=3 | .hold_minutes=30 | .switch_percent=10 | .probe_timeout=6' >/dev/null
for setting in health_minutes=1 sweep_minutes=3 hold_minutes=30 switch_percent=10 probe_timeout=6; do
 grep -Fxq "set veyra.main.$setting" "$UCI_BATCH"
done
echo "$defaults" | jq -e '.fail_closed==false' >/dev/null
configure '.fail_closed="1"' | jq -e '.error' >/dev/null
configure '.fail_closed=true' >/dev/null
grep -Fxq 'set veyra.main.fail_closed=1' "$UCI_BATCH"
echo "$defaults" | jq -e '.trace==false' >/dev/null
configure '.trace="1"' | jq -e '.error' >/dev/null
configure '.trace=true' >/dev/null
grep -Fxq 'set veyra.main.trace=1' "$UCI_BATCH"
configure '.profile=8' | jq -e '.error' >/dev/null
configure '.profile=5 | .jitter=150 | .loss=3000' >/dev/null
grep -Fxq "set veyra.main.loss=3000" "$UCI_BATCH"
configure '.auto_lists="yes"' | jq -e '.error' >/dev/null
configure '.auto_lists=true' >/dev/null
grep -Fxq 'set veyra.main.auto_lists=1' "$UCI_BATCH"
configure '.usage="yes"' | jq -e '.error' >/dev/null
configure '.usage=true' >/dev/null
grep -Fxq 'set veyra.main.usage=1' "$UCI_BATCH"
configure '.hybrid="yes"' | jq -e '.error' >/dev/null
configure '.hybrid=true' >/dev/null
grep -Fxq 'set veyra.main.hybrid=1' "$UCI_BATCH"
configure '.detect="yes"' | jq -e '.error' >/dev/null
configure '.detect=true' >/dev/null
grep -Fxq 'set veyra.main.detect=1' "$UCI_BATCH"
echo "$defaults" | jq -e '.probe_new==false' >/dev/null
configure '.probe_new="yes"' | jq -e '.error' >/dev/null
configure '.probe_new=true' >/dev/null
grep -Fxq 'set veyra.main.probe_new=1' "$UCI_BATCH"
echo "$defaults" | jq -e '.auto_pool==false' >/dev/null
configure '.auto_pool="yes"' | jq -e '.error' >/dev/null
configure '.auto_pool=true' >/dev/null
grep -Fxq 'set veyra.main.auto_pool=1' "$UCI_BATCH"
# A closed flow disappears from conntrack but its measured bytes remain by MAC.
sed "s|/tmp/dhcp.leases|$d/leases|g;s|/proc/net/nf_conntrack|$d/flows|g;s|/var/run/veyra/|$d/|g" packages/settings >"$d/test"
echo '0 00:11:22:33:44:55 192.0.2.3 lab' >"$d/leases"
touch "$d/flows" "$d/usage.enabled"
jq -n '{updated:now,totals:{"00:11:22:33:44:55":1234},current:{"00:11:22:33:44:55":50},week:{"00:11:22:33:44:55":9000}}' >"$d/devices.json"
sh "$d/test" settings | jq -e '.clients[0]|.bytes==-1 and .observed==1234 and .hour==50 and .week==9000' >/dev/null
rm "$d/usage.enabled"
sh "$d/test" settings | jq -e '.clients[0].observed==null' >/dev/null
echo "$defaults" | jq -e '.list_limit==256 and .rule_limit==100000 and .detect_limit==2000 and .event_limit==500 and .probe_history==12' >/dev/null
for bad in '.rule_limit=-1' '.event_limit=0' '.list_limit=257' '.detect_limit=2001' '.probe_history=4' '.rule_limit=1.5' '.detect_limit=false';do
 configure "$bad" | jq -e '.error' >/dev/null
done
configure '.detect_limit=750 | .probe_history=7 | .event_limit=150 | .list_limit=12 | .rule_limit=4567' >/dev/null
for setting in detect_limit=750 probe_history=7 event_limit=150 list_limit=12 rule_limit=4567;do
 grep -Fxq "set veyra.main.$setting" "$UCI_BATCH"
done

# One rollback point across repeated LuCI saves. Never overwrite external edits.
cat >"$d/veyra" <<'STUB'
#!/bin/sh
if [ "$1" = dns-upstreams ]; then echo "$2"; exit; fi
[ "$1" = recover ]
STUB
chmod +x "$d/veyra"
sed -i 's|batch) cat >"$UCI_BATCH";;|batch) cat >"$UCI_BATCH"; cp "$UCI_BATCH" "$VEYRA_CONFIG";;|' "$d/uci"
echo '{}' >"$d/active.json"
echo '[]' >"$d/preferred.json"
echo 123 >"$d/pid"
echo original >"$VEYRA_CONFIG"
configure '.hold_minutes=10' >/dev/null
configure '.hold_minutes=30' >/dev/null
test "$(cat "$d/settings.before")" = original
packages/trial prepare
configure '.hold_minutes=1' | jq -e '.error' >/dev/null
touch "$d/trial.pending/started"
packages/trial start
test -e "$d/settings.restored"
test "$(cat "$VEYRA_CONFIG")" = original
configure '.hold_minutes=15' >/dev/null
packages/trial prepare
echo external >"$VEYRA_CONFIG"
touch "$d/trial.pending/started"
packages/trial start
test -e "$d/settings.skipped"
test "$(cat "$VEYRA_CONFIG")" = external
configure '.resolver="google-dot;bad"' | jq -e '.error' >/dev/null
configure '.usage_usb="true"' | jq -e '.error' >/dev/null
configure '.usage_usb=true|.resolver="cloudflare-doh"' >/dev/null
grep -Fxq 'set veyra.main.usage_usb=1' "$UCI_BATCH"
grep -Fxq 'set veyra.main.resolver=cloudflare-doh' "$UCI_BATCH"
printf '%s\n' '#!/bin/sh' 'echo "$@"' >"$d/dnsproxy"
chmod +x "$d/dnsproxy"
sh packages/resolver cloudflare-doh | grep -Fxq -- "-l 127.0.0.1 -p 10553 -u $d/upstreams.txt -b 1.1.1.1:53 --cache --cache-size=1048576"
grep -Fxq cloudflare-doh "$d/upstreams.txt"
sh packages/resolver google-dot | grep -Fq -- "-u $d/upstreams.txt -b 8.8.8.8:53"
grep -Fxq google-dot "$d/upstreams.txt"
if sh packages/resolver arbitrary; then exit 1; fi
