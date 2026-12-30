#!/bin/sh
# Opt-in live smoke test. Use isolated high ports, never the system resolver.
set -eu
export VEYRA_RUN=$(mktemp -d)
export VEYRA_DIR="$VEYRA_RUN"
proxy=
forwarder=
cleanup(){
 for pid in "$forwarder" "$proxy"; do
  [ -n "$pid" ] || continue
  kill "$pid" 2>/dev/null || :
  wait "$pid" 2>/dev/null || :
 done
 rm -f "$VEYRA_RUN/upstreams.txt" "$VEYRA_RUN/upstreams.tmp" "$VEYRA_RUN/catalog.json"
 rmdir "$VEYRA_RUN"
}
trap cleanup EXIT
if [ "${2:-}" = group ]; then
 cat >"$VEYRA_DIR/catalog.json" <<'JSON'
{"sources":{},"disabled":[],"routes":{"groups":[{"name":"test","lists":["demo"],"strategy":"random","resolver":"cloudflare-doh","members":["aaaaaaaaaaaaaaaaaaaaaaaa"]}],"lists":[{"name":"demo","proxy":["example.org"],"networks":[]}]}}
JSON
fi
packages/resolver "${1:-cloudflare-doh}" &
export VEYRA_RUN=$(mktemp -d)
export VEYRA_DIR="$VEYRA_RUN"
proxy=$!
dnsmasq --keep-in-foreground --conf-file=/dev/null --no-hosts --no-resolv \
 --listen-address=127.0.0.1 --bind-interfaces --port=10554 --cache-size=0 \
 --server=127.0.0.1#10553 &
forwarder=$!
sleep 1
for mode in +notcp +tcp; do
 kill -0 "$proxy" && kill -0 "$forwarder" || exit 1
 answer=$(dig @127.0.0.1 -p 10554 example.org A "$mode" +time=5 +tries=1 +short)
 echo "$answer" | grep -Eq '^[0-9.]+$'
 echo "$mode passed"
done
