#!/bin/sh
# Opt-in live smoke test. Use isolated high ports, never the system resolver.
set -eu
proxy=
forwarder=
cleanup(){
 for pid in "$forwarder" "$proxy"; do
  [ -n "$pid" ] || continue
  kill "$pid" 2>/dev/null || :
  wait "$pid" 2>/dev/null || :
 done
}
trap cleanup EXIT
packages/resolver "${1:-cloudflare-doh}" &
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
