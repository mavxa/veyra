#!/bin/sh
set -eu
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
rank(){
 echo "$1" >"$d/history"
 result=$(echo '{"outbounds":[{"tag":"node-a"},{"tag":"node-b"}]}' | jq -r --arg confirm "${8-b}" --argjson threshold "${9:-15}" --argjson started "${7:-0}" --argjson profile "${6:-0}" --argjson hold "${5:-300}" --argjson preferred "${4:-[]}" --slurpfile history "$d/history" --arg current a --argjson now 1000 --argjson age "$2" -f packages/rank.jq)
 test "$result" = "$3"
}
rank '{"a":[[999,100]],"b":[[999,92]]}' 500 a
rank '{"a":[[999,200]],"b":[[999,50]]}' 50 a
rank '{"a":[[999,200]],"b":[[999,50]]}' 500 b
rank '{"a":[[995,20],[998,null],[999,null]],"b":[[999,90]]}' 30 b
rank '{"a":[[999,200]],"b":[[999,175]]}' 500 a
rank '{"a":[[999,200]],"b":[[999,175]]}' 500 b '["b"]'
rank '{"a":[[999,200]],"b":[[998,null],[999,null]]}' 500 a '["b"]'
rank '{"a":[[999,200]],"b":[[999,50]]}' 500 a '[]' 600
rank '{"a":[[999,200]],"b":[[999,50]]}' 60 b '[]' 60
rank '{"a":[[995,20],[998,null],[999,null]],"b":[[999,90]]}' 30 b '[]' 1800
rank '{"a":[[995,20],[996,22],[997,null],[998,null],[999,20]],"b":[[999,90]]}' 30 b
rank '{"a":[[995,20],[996,null],[997,null],[998,20],[999,20]],"b":[[999,90]]}' 30 a
rank '{"a":[[999,200]],"b":[[999,200]]}' 500 b '["b"]' 300 4
rank '{"a":[[998,10],[999,130]],"b":[[999,120]]}' 500 b '[]' 300 1
# A failed challenger cannot replace a live node, even with a low average.
rank '{"a":[[999,400]],"b":[[995,10],[996,10],[997,10],[998,10],[999,null]]}' 500 a
# A single miss is tolerated on the incumbent during hold.
rank '{"a":[[998,50],[999,null]],"b":[[999,60]]}' 30 a
# No successful alternative after two failures: release the override.
rank '{"a":[[998,null],[999,null]],"b":[[998,10],[999,null]]}' 30 ''

# A skipped batch cannot displace the incumbent with an old success.
rank '{"a":[[999,200]],"b":[[950,10]]}' 500 a '[]' 300 0 990
rank '{"a":[[950,200]],"b":[[950,10]]}' 500 skip '[]' 300 0 990
rank '{"a":[[999,200]],"b":[[990,10]]}' 500 b '[]' 300 0 990

# Stockholms 45.89 vs Germany FF 61.08 with both favorites.
pair='{"a":[[995,75],[996,54],[997,49],[998,46],[999,50]],"b":[[995,47],[996,34],[997,52],[998,37],[999,47]]}'
rank "$pair" 500 a '["a","b"]' 300 0 990 ''
rank "$pair" 500 b '["a","b"]' 300 0 990 b
rank "$pair" 500 a '["a","b"]' 300 0 990 b 30
rank "$pair" 500 a '["a","b"]' 300 0 990 c
rank '{"a":[[999,20]],"b":[[999,16]]}' 500 a
rank '{"a":[[999,100]],"b":[[999,85]]}' 500 b
rank '{"a":[[998,null],[999,null]],"b":[[999,90]]}' 1 b '[]' 300 0 990 ''
