#!/bin/sh
set -eu
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
sed -n '/^measure(){/,/^}/p' packages/probe >"$dir/function"
. "$dir/function"
timeout=4
curl(){ printf '%s\n' "$sample"; }
check(){
 sample=$1
 url=''
 measure 1 | jq -e "$2" >/dev/null
}
check '204 1 0.402 0
204 0 0.053 0' '.ms==53 and .cold==402 and .reused'
check '000 0 6 28' '.error=="timeout"'
check '000 0 1 35' '.error=="tls"'
check '403 1 0.4 0' '.error=="http403"'
check '000 0 0 60' '.error=="cert"'
sed -n '/^keep=/,$p' packages/probe >"$dir/history-test"
# Interactive probes must bring only the required helper, never give it its own inbound.
sed -n '/^jq -ce --argjson ids /,/^.*>.*test.json.*fail inactive/p' packages/probe >"$dir/select"
ids='["abc"]'
pool=$dir/pool
echo '{"outbounds":[{"tag":"node-abc","streamSettings":{"sockopt":{"dialerProxy":"hop-def"}}},{"tag":"node-def"},{"tag":"hop-def"},{"tag":"hop-ghi"}]}' >"$pool"
fail(){ exit 1; }
. "$dir/select"
jq -e '(.inbounds|map(.tag))==["node-abc"] and (.outbounds|map(.tag))==["node-abc","hop-def"]' "$dir/test.json" >/dev/null
cd "$dir"
echo '{"sample":{"ms":12}}' >report
uci(){ echo 5; }
jq -n '{sample:[range(10)|[now,50]]}' >history.json
. "$dir/history-test" >/dev/null
jq -e '(.sample|length)==5 and .sample[-1][1]==12' history.json >/dev/null

[ ! -f ranking.json ]
generation=7
echo 7 >pid
set -- stable
. "$dir/history-test" >/dev/null
jq -e '.sample[-1][1]==12' ranking.json >/dev/null
echo '{"sample":{"ms":999}}' >report
set -- favorite
. "$dir/history-test" >/dev/null
jq -e '.sample[-1][1]==999' history.json >/dev/null
echo 8 >pid
set -- stable
. "$dir/history-test" >/dev/null
jq -e '.sample|length==1 and .[0][1]==12' ranking.json >/dev/null
