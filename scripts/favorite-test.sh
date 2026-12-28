#!/bin/sh
set -eu
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
sed -e "s|^cd /var/run/veyra|cd $dir|" -e "s|^base=.*|base=$dir|" -e '/^ if .*pool.*sleep/,$d' packages/stable >"$dir/sweep"
echo done >>"$dir/sweep"
echo '{"api":{},"routing":{"balancers":[{}]},"outbounds":[{"tag":"node-a"},{"tag":"node-b"}]}' >"$dir/active.json"
printf "%s\n" "#!/bin/sh" 'echo "$1:$(jq -r .ids[0])" >&3' >"$dir/probe"
chmod +x "$dir/probe"
veyra(){ echo '{"favorites":["b","c","d"],"nodes":[{"id":"b","enabled":true},{"id":"c","enabled":true},{"id":"d","enabled":false}]}'; }
uci(){ echo 1; }
sleep(){ [ "$1" != 10 ] || { [ ! -e once ] || exit 0; touch once; }; }
run(){ exec 3>&1; rm -f "$dir/once"; . "$dir/sweep"; }
[ "$(run 1)" = "stable:b
stable:a
favorite:c" ]
[ "$(run 0)" = "favorite:b
favorite:c" ]
