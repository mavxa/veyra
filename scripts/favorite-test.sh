#!/bin/sh
set -eu
dir=$(mktemp -d)
export VEYRA_DIR="$dir"
trap 'rm -rf "$dir"' EXIT
sed -e "s|^cd /var/run/veyra|cd $dir|" -e "s|^base=.*|base=$dir|" -e '/^ if .*pool.*sleep/,$d' packages/stable >"$dir/sweep"
echo done >>"$dir/sweep"
echo '{"api":{},"routing":{"balancers":[{}]},"outbounds":[{"tag":"node-a"},{"tag":"node-b"}]}' >"$dir/active.json"
printf "%s\n" "#!/bin/sh" 'echo "$1:$(jq -r .ids[0])" >&3' >"$dir/probe"
chmod +x "$dir/probe"
ln -s /bin/false "$dir/watchdog"
veyra(){ echo '{"favorites":["b","c","d"],"nodes":[{"id":"b","enabled":true},{"id":"c","enabled":true},{"id":"d","enabled":false}]}'; }
uci(){ echo 1; }
sleep(){ [ "$1" != 10 ] || { [ ! -e once ] || exit 0; touch once; }; }
run(){ exec 3>&1; rm -f "$dir/once"; . "$dir/sweep"; }
[ "$(run 1)" = "stable:b
stable:a
favorite:c" ]
[ "$(run 0)" = "favorite:b
favorite:c" ]
veyra(){ echo '{"poolDelta":{"addedIds":["m","b","c","d","e"]},"sources":[{"name":"sub","online":true}],"favorites":["b"],"nodes":[{"id":"m","source":"@manual"},{"id":"b","enabled":true,"source":"sub"},{"id":"c","source":"sub"},{"id":"d","source":"sub"},{"id":"e","source":"sub"}]}'; }
jq -n '{c:[[now,null]],d:[[1,30]]}' >"$dir/history.json"
[ "$(run 0)" = "favorite:b
new:e" ]
uci(){ case "$3" in veyra.main.probe_new) echo 0;; *) echo 1;; esac; }
[ "$(run 0)" = "favorite:b" ]
veyra(){ return 1; }
[ "$(run 1)" = "stable:a
stable:b" ]

# Run the selection phase too. A replaced core or pending route must not receive a pin.
sed -e "s|^cd /var/run/veyra|cd $dir|" -e "s|^base=.*|base=$dir|" packages/stable >"$dir/sweep"
cp packages/rank.jq "$dir/"
cat >"$dir/probe" <<'PROBE'
#!/bin/sh
jq -n '{a:[[now,10]],b:[[now,200]]}' >ranking.json
if [ -e restart ];then echo 2 >pid;fi
PROBE
xray(){ echo "$*" >>calls; }
echo 1 >"$dir/pid"
touch "$dir/restart"
(run 1)
test ! -e "$dir/calls"
rm "$dir/restart"
touch "$dir/routing.pending"
(run 1)
test ! -e "$dir/calls"
rm "$dir/routing.pending"
(run 1)
grep -q 'auto node-a$' "$dir/calls"
grep -q '^a ' "$dir/choice"

# A faster challenger must win two real sweeps before replacing a healthy pin.
echo 'b 1' >"$dir/choice"
: >"$dir/calls"
sleep(){
 if [ "$1" = 10 ] && [ -s calls ];then
  if [ "$(wc -l <calls)" = 2 ];then exit 0;fi
  jq -e '.why=="confirm" and .pending=="a" and .id=="b" and .score==200 and .other.score==10' selection.json >/dev/null
 fi
}
(run 1)
grep -q '^a ' "$dir/choice"
jq -e '.why=="score" and .id=="a" and .score==10 and .other.id=="b"' "$dir/selection.json" >/dev/null
