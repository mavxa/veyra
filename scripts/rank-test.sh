#!/bin/sh
set -eu
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
rank(){
 echo "$1" >"$d/history"
 result=$(echo '{"outbounds":[{"tag":"node-a"},{"tag":"node-b"}]}' | jq -r --slurpfile history "$d/history" --arg current a --argjson now 1000 --argjson age "$2" -f packages/rank.jq)
 test "$result" = "$3"
}
rank '{"a":[[999,100]],"b":[[999,92]]}' 500 a
rank '{"a":[[999,200]],"b":[[999,50]]}' 50 a
rank '{"a":[[999,200]],"b":[[999,50]]}' 500 b
rank '{"a":[[995,20],[998,null],[999,null]],"b":[[999,90]]}' 30 b
