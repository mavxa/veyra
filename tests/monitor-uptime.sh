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
