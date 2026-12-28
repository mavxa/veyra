#!/bin/sh
# Force a post-apply failure inside an isolated network with a real Xray.
set -eu
exec unshare -Urn sh -eu <<'LAB'
ip link set lo up
root=$(mktemp -d)
export PATH="$PWD/backend/target/debug:$PATH" VEYRA_DIR="$root/db" VEYRA_RUN="$root/run"
pid=
trap 'if [ -n "$pid" ];then kill "$pid" 2>/dev/null || :;fi; rm -rf "$root"' EXIT
echo '{"links":"trojan://synthetic@example.org:443#lab"}'|veyra add >/dev/null
veyra run >/dev/null 2>&1 &
pid=$!
sleep 1
kill -0 "$pid"
echo '{"routes":{"proxy":["new.example.org"]}}'|veyra routes >/dev/null
packages/trial prepare
kill "$pid"
wait "$pid" || :
pid=
packages/trial start >/dev/null 2>&1 &
pid=$!
sleep 1
jq -e 'any(.routing.rules[]; .domain==["domain:new.example.org"])' "$VEYRA_RUN/active.json" >/dev/null
kill "$(cat "$VEYRA_RUN/pid")"
sleep 3
kill -0 "$pid"
veyra metrics|jq -e '.startup=="restored" and .running' >/dev/null
veyra list|jq -e '.routes.proxy==["new.example.org"]' >/dev/null
jq -e 'all(.routing.rules[]; .domain!=["domain:new.example.org"])' "$VEYRA_RUN/active.json" >/dev/null
echo 'Previous runtime restored and new catalog preserved'
LAB
