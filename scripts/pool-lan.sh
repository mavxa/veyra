#!/usr/bin/env bash
# Linux, Python 3.12+, cargo build in backend, xray on PATH.
# POOL_FAILURE=https (default), busy, disabled, interrupted, respawn,
# interrupted-respawn, direct, probe or opt-out.
# Use private mounts so even absolute OpenWrt paths run the code under test.
set -euo pipefail
exec unshare -Urnm -- bash -euo pipefail <<'LAB'
mount -t tmpfs tmpfs /run
mkdir /run/usr /run/lab /run/lab/bin /run/lab/libexec
mount --bind /usr /run/usr
ln -s /run/usr/{lib,lib64,share,sbin,local} /run/lab/
ln -s /run/usr/bin/{env,sh,bash} /run/lab/bin/
ln -s "$PWD/backend/target/debug/veyra" /run/lab/bin/veyra
ln -s "$PWD/packages" /run/lab/libexec/veyra
export PATH="/run:/usr/bin:$PATH:/run/usr/bin"
mount --bind /run/lab /usr
hash -r
cat >/run/uci <<'SH'
#!/bin/sh
case "$3" in
  veyra.main.auto_pool) if [ -e /run/disabled ]; then echo 0; else echo 1; fi;;
  veyra.main.hybrid) echo 1;;
  *) exit 1;;
esac
SH
# Let the test advance the guard one health check at a time.
mkdir /run/clock
printf '%s\n' '#!/bin/sh' 'echo ready' 'read -r tick' > /run/clock/sleep
chmod +x /run/uci /run/clock/sleep
export VEYRA_DIR=/run/catalog VEYRA_RUN=/var/run/veyra
export VEYRA_AUTO_POOL=1 VEYRA_LAN=lan0 VEYRA_TPROXY_BIND=10.77.0.1 VEYRA_DNS=0
export VEYRA_POOL_SESSION=first
unset VEYRA_TPROXY6
export SSL_CERT_FILE=/run/cert.pem CURL_CA_BUNDLE=/run/cert.pem
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=feed.test \
  -addext subjectAltName=DNS:feed.test,DNS:www.gstatic.com \
  -keyout /run/key.pem -out "$SSL_CERT_FILE" 2>/dev/null
echo 'hosts: files' >/run/nsswitch
echo '1.1.1.1 feed.test www.gstatic.com' >/run/hosts
mount --bind /run/nsswitch /etc/nsswitch.conf
mount --bind /run/hosts /etc/hosts
ip link set lo up
ip addr add 1.1.1.1/32 dev lo
unshare -n sleep 90 &
client=$!
trap 'kill "$client" 2>/dev/null || true' EXIT
for i in {1..100}; do
  [[ $(readlink "/proc/$client/ns/net") != "$(readlink /proc/self/ns/net)" ]] && break
  sleep .02
done
[[ $(readlink "/proc/$client/ns/net") != "$(readlink /proc/self/ns/net)" ]]
ip link add lan0 type veth peer name client0
ip link set client0 netns "$client"
ip addr add 10.77.0.1/24 dev lan0
ip link set lan0 up
nsenter -t "$client" -n ip addr add 10.77.0.2/24 dev client0
nsenter -t "$client" -n ip link set client0 up
nsenter -t "$client" -n ip route add default via 10.77.0.1
sysctl -qw net.ipv4.conf.all.src_valid_mark=0
VEYRA_TEST_NS=$(readlink /proc/self/ns/net) python3 scripts/pool-lan.py "$client"
LAB
