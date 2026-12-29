#!/bin/sh
# Run from a trusted rollback bundle containing one verified APK pair.
set -eu
umask 077
cd "$(dirname "$0")"
case ${1:-} in ""|--check) ;; *) exit 2;; esac
mode=${1:-}
set -- ./veyra-*.apk ./luci-app-veyra-*.apk
[ "$#" -eq 2 ]
for file do
  [ -f "$file" ]
  awk -v file="${file#./}" '$2==file {found=1} END{exit !found}' packages.sha
done
sha256sum -c packages.sha
dir=${VEYRA_DIR:-/etc/veyra}
work=$(mktemp -d /tmp/veyra-rollback.XXXXXX)
trap 'rm -rf "$work"' EXIT
sha256sum "$dir/catalog.json" >"$work/current.sha"
apk extract --allow-untrusted --destination "$work" "$1" >/dev/null
if ! "$work/usr/bin/veyra" check >/dev/null;then
  echo 'Previous Veyra cannot validate the current catalog. No packages changed. Review the pre-upgrade backup before retrying.' >&2
  exit 1
fi
# Serialize against catalog writers after the candidate releases its own lock.
exec 9<"$dir"
flock -n 9
sha256sum -c "$work/current.sha"
echo 'Previous version accepts current catalog'
[ "$mode" != --check ] || exit 0
apk add --no-network --allow-untrusted "$@"
if [ -f network.local ];then cp network.local /usr/libexec/veyra/network;fi
flock -u 9
veyra check >/dev/null
