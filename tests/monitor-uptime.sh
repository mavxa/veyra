#!/bin/sh
set -eu
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
sed -n '/^xray_uptime() {$/,/^}$/p' "$(dirname "$0")/../packages/monitor" > "$dir/function"
. "$dir/function"
mkdir "$dir/42"
echo 42 > "$dir/pid"
stat_line() {
 printf '42 (%s) %s' "$1" "$2"
 # Fields 4 through 21 precede starttime.
 printf ' 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 %s 0\n' "$3"
}
check() {
 value=$(xray_uptime "$dir/pid" "$dir" 2>/dev/null) || value=
 [ "$value" = "$1" ] || { echo "Expected '$1', got '$value'" >&2; exit 1; }
}
echo '90123.75 0.00' > "$dir/uptime"
stat_line xray S 12350 > "$dir/42/stat"
check 90000
echo '124.00 0.00' > "$dir/uptime"
check 0
stat_line xray S 12500 > "$dir/42/stat"
check ''
stat_line other S 12350 > "$dir/42/stat"
check ''
stat_line xray Z 12350 > "$dir/42/stat"
check ''
echo 43 > "$dir/pid"
check ''

sed -n '/^proxy_totals() {$/,/^}$/p' "$(dirname "$0")/../packages/monitor" > "$dir/totals"
. "$dir/totals"
totals=$(proxy_totals <<'JSON'
{"stat":[
 {"name":"outbound>>>node-a>>>traffic>>>uplink","value":"1024"},
 {"name":"outbound>>>node-b>>>traffic>>>uplink","value":32},
 {"name":"outbound>>>node-a>>>traffic>>>downlink","value":0},
 {"name":"outbound>>>node-b>>>traffic>>>downlink","value":521},
 {"name":"outbound>>>direct>>>traffic>>>downlink","value":99}
]}
JSON
)
[ "$totals" = '{"up":1056,"down":521}' ]
if echo '{"stat":[]}' | proxy_totals; then exit 1; fi

sed -n '/^recent_events() {$/,/^}$/p' "$(dirname "$0")/../packages/monitor" > "$dir/recent"
. "$dir/recent"
[ -z "$(recent_events "$dir")" ]
cat > "$dir/watchdog.events" <<'EOF'
1700000000 suspect 1 0 0 0 0 0 0 98 3/10
1700000010 ok 1 1 1 - 1 1 0 98 3/10
1700000020 suspect 1 0 0 0 0 0 0 98 3/10
1700000030 offline 1 0 0 0 0 0 0 98 3/10
1700000040 ok 1 1 1 - 1 1 0 98 3/10
1700000050 proxy 1 1 1 - 1 0 0 98 3/10
EOF
printf '%s\n' '1700000051 added https://private.invalid/key' '1700000052 removed bad..host' > "$dir/detect.events"
printf '1700000053 added example.org' >> "$dir/detect.events"
echo '1700000054 timeout' > "$dir/trial.restored"
[ "$(recent_events "$dir")" = '1700000030 offline
1700000040 ok
1700000050 proxy
1700000053 added example.org
1700000054 timeout' ]
: > "$dir/trial.restored"
recent_events "$dir" | tail -1 | grep -q ' restored$'
