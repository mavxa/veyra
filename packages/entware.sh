#!/bin/sh
# Experimental KeeneticOS / Entware CLI. No firewall or startup changes.
set -eu
umask 077
export PATH="/opt/bin:/opt/sbin:$PATH"
export VEYRA_DIR=/opt/etc/veyra VEYRA_RUN=/opt/var/run/veyra
case "${1:-}" in
  add|list|check|select|toggle|import|rollback|run) ;;
  *) echo "Usage: veyra {add|list|check|select|toggle|import|rollback|run}" >&2; exit 2 ;;
esac
mkdir -p "$VEYRA_DIR" "$VEYRA_RUN"
exec /opt/libexec/veyra/veyra "$@"
