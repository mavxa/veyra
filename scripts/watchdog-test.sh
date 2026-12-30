#!/bin/sh
set -eu
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
export VEYRA_RUN=$dir
cat >"$dir/mock" <<'MOCK'
#!/bin/sh
case ${0##*/} in
 ip) echo 'default via 192.0.2.1';;
 ping|nslookup) exit 1;;
 curl) test -f "$VEYRA_RUN/restored";;
 sleep)
  case $(wc -l <watchdog.log) in
   1) grep -q ' suspect ' watchdog.log;;
   2) touch restored;;
   3) exit 42;;
  esac;;
esac
MOCK
chmod +x "$dir/mock"
for tool in ip ping nslookup curl sleep; do ln -s mock "$dir/$tool"; done
PATH="$dir:$PATH" packages/watchdog || test "$?" = 42
test "$(cut -d' ' -f2 "$dir/watchdog.events"|xargs)" = "suspect offline dns"
! packages/watchdog offline || exit 1
sed -i '3d' "$dir/watchdog.log"
packages/watchdog offline
echo '1 offline' >"$dir/watchdog.log"
if packages/watchdog offline; then exit 1; fi
