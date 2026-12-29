#!/bin/sh
set -eu
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
export PATH="$d:$PATH" UCI_BATCH="$d/batch"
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
echo "$defaults" | jq -e '.devices | type=="array" and all(.[]; .!="lo" and .!="br-lan")' >/dev/null
echo "$defaults" | jq -e '.health_minutes==3 and .sweep_minutes==5 and .hold_minutes==5 and .probe_timeout==4' >/dev/null
configure(){
 echo "$defaults" | jq "$1" | jq -c '{payload:tostring}' | sh packages/settings configure
}
configure '.health_minutes=2' | jq -e '.error' >/dev/null
configure '.probe_timeout="4"' | jq -e '.error' >/dev/null
test ! -e "$UCI_BATCH"
configure '.health_minutes=1 | .sweep_minutes=3 | .hold_minutes=30 | .probe_timeout=6' >/dev/null
for setting in health_minutes=1 sweep_minutes=3 hold_minutes=30 probe_timeout=6; do
 grep -Fxq "set veyra.main.$setting" "$UCI_BATCH"
done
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
