#!/bin/sh
# Limit only synthetic CLI children, never the active Xray or system memory.
set -eu
umask 077
[ "$(uname -m)" = aarch64 ]
[ "$(df -Pk /tmp | awk 'END {print $4}')" -gt 32768 ]
lab=$(mktemp -d /tmp/veyra-memory.XXXXXX)
trap 'rm -rf "$lab"' EXIT
export VEYRA_DIR="$lab" VEYRA_RUN="$lab/run" TMPDIR="$lab"
cd "$lab"
jq -n '{disabled:[],sources:{"sample":{body:([range(1;2001)|"trojan://synthetic@example.org:\(10000+.)#lab\(.)"]|join("\n")),usage:null,hours:0,updated:1,exclude:[],countries:[]}}}' >catalog.json
sha256sum catalog.json >baseline
ulimit -c 0
# A failed update must leave the previous catalog readable.
jq -c '{name:"sample",body:"trojan://synthetic@example.org:443#replacement"}' catalog.json >request
if (ulimit -v 4096; veyra import <request >result) 2>failure;then
 echo "Expected constrained import to fail" >&2
 exit 1
fi
sha256sum -c baseline
for i in $(seq 1 100);do
 [ "$(awk '/^MemAvailable:/{print $2}' /proc/meminfo)" -gt 65536 ]
 (ulimit -v 32768; veyra list) >result
 jq -e '(.nodes|length)==2000 and .outbounds==2000' result >/dev/null
 sleep 1
done
sha256sum -c baseline
echo "100 reads of 2000 nodes under 32 MiB OK"
veyra import <request >result
jq -e '(.nodes|length)==1' result >/dev/null
echo "Same import succeeds without the forced memory limit"
