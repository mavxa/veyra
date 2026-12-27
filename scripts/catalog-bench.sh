#!/bin/sh
# Read-only benchmark of the list command against synthetic entries in tmpfs.
set -eu
umask 077
dir=$(mktemp -d /tmp/veyra-bench.XXXXXX)
trap 'rm -rf "$dir"' EXIT
export VEYRA_DIR="$dir" VEYRA_RUN="$dir/run"
for n in 100 500 2000 2001;do
 jq -n --argjson n "$n" '{disabled:[],sources:{"@manual":{body:([range(1;$n+1)|"trojan://synthetic@example.org:\(10000+.)#lab\(.)"]|join("\n")),usage:null,hours:0,updated:1,exclude:[],countries:[]}}}' >"$dir/catalog.json"
 echo "nodes=$n"
 if [ "$n" = 2001 ];then
  if veyra list >"$dir/report";then exit 1;fi
  jq -e '.error=="limit"' "$dir/report" >/dev/null
 else
  /usr/bin/time -v veyra list >"$dir/report" 2>"$dir/timing"
  jq -e --argjson n "$n" '(.nodes|length)==$n and .outbounds==$n' "$dir/report" >/dev/null
  grep -E 'Elapsed|Maximum resident' "$dir/timing"
 fi
done
