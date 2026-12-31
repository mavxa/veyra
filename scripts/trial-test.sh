#!/bin/sh
set -eu
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
export PATH="$dir:$PATH" VEYRA_RUN="$dir" VEYRA_DIR="$dir"
echo old >"$dir/active.json"
echo preferred >"$dir/preferred.json"
cat >"$dir/veyra" <<'STUB'
#!/bin/sh
set -eu
if [ "$1" = recover ];then
 test "$(cat recovery.json)" = old
 test "$(cat recovery-preferred.json)" = preferred
 touch recovered
 exit 0
fi
if [ "$SCENARIO" = prepare ];then exit 1;fi
echo $$ >pid
echo new >active.json
case "$SCENARIO" in
 crash) exit 1;;
 ok) echo active >health; /bin/sleep 2;;
 timeout) exec /bin/sleep 10;;
esac
STUB
chmod +x "$dir/veyra"
for scenario in prepare crash timeout ok;do
 echo old >"$dir/active.json"
 rm -f "$dir/health" "$dir/recovered" "$dir/trial.restored"
 packages/trial prepare
 if packages/trial prepare 2>/dev/null;then exit 1;fi
 if [ "$scenario" = timeout ];then
  printf '#!/bin/sh\nexec /bin/sleep 0.02\n' >"$dir/sleep"
  chmod +x "$dir/sleep"
 else rm -f "$dir/sleep";fi
 SCENARIO="$scenario" packages/trial start
 test ! -e "$dir/trial.pending"
 if [ "$scenario" = ok ];then
  test ! -e "$dir/recovered"
 else
  test -e "$dir/recovered"
  reason=$scenario
  if [ "$reason" = crash ];then reason=exit;fi
  grep -Eq "^[0-9]+ $reason$" "$dir/trial.restored"
 fi
 echo "$scenario OK"
done
