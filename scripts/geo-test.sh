#!/bin/sh
set -eu
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
mkdir -p "$d/etc/apk/keys" "$d/etc/apk/repositories.d" "$d/etc/veyra" "$d/var/run" "$d/usr/share/xray"
touch "$d/etc/apk/arch" "$d/etc/veyra/catalog.json"
sed -e "s|/etc/|$d/etc/|g;s|/var/run/|$d/var/run/|g;s|/usr/share/xray|$d/usr/share/xray|g" -e 's|^ cp -r .*||;s|^ mkdir -p .*etc/apk.*||' packages/geodata >"$d/geo"
cat >"$d/apk" <<'STUB'
#!/bin/sh
set -eu
[ "$1" = --root ]
mkdir -p "$2/usr/share/v2ray"
echo "${DATA:-one}" >"$2/usr/share/v2ray/geosite.dat"
STUB
printf '%s\n' '#!/bin/sh' 'exit 0' >"$d/xray"
printf '%s\n' '#!/bin/sh' '[ "${REJECT:-0}" = 0 ]' >"$d/veyra"
printf '%s\n' '#!/bin/sh' 'echo "disk 0 0 ${FREE:-100000} 0 /"' >"$d/df"
chmod +x "$d/geo" "$d/apk" "$d/xray" "$d/veyra" "$d/df"
export PATH="$d:$PATH"
cd "$d"
file=etc/veyra-geo/geosite.dat
if FREE=32 geo update geosite;then exit 1;fi
geo update geosite
[ "$(cat "$file")" = one ]
if DATA=bad REJECT=1 geo update geosite;then exit 1;fi
[ "$(cat "$file")" = one ]
geo daily
DATA=two geo due
[ "$(cat "$file")" = two ]
DATA=three geo due
[ "$(cat "$file")" = two ]
geo rollback geosite
[ "$(cat "$file")" = one ]
geo status | jq -e '.geo.daily==false and .geo.files[0].backup and .geo.files[0].managed' >/dev/null
