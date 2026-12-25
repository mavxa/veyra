# Veyra

Private OpenWrt proxy manager. Rust CLI, Xray-core, React and LuCI. MIT.
Pre-alpha for isolated testing. No Podkop dependency.

## Scope

- Local SOCKS on `127.0.0.1:10808`. No transparent LAN interception, DNS takeover or firewall changes.
- Manual VLESS and Trojan links, HTTPS feeds, Base64 and compatible Xray JSON. The parser reads legacy and flat settings. The generator targets Xray 26.12.22 and requires TLS or REALITY. Hysteria2, chains and nonempty advanced XHTTP extra objects are excluded from runtime generation.
- Automatic selection uses Xray leastPing for multiple eligible endpoints. A pinned node takes precedence. Blocked domain suffixes win over direct routes. Other destinations use the proxy. Use SOCKS remote DNS to pass domain names.
- Identical link identities share an outbound and a switch. Per-source filters do not remove a separate manual copy. Changed credentials produce new identities. Use country or name rules to exclude rotating nodes.
- Configuration changes validate through Xray before atomic replacement. One previous catalog is retained. A catalog rollback is not an automatic connectivity rollback.
- The service polls scheduled feeds every 15 minutes while running. Catalog changes take effect on service restart. The UI shows the saved plan, not live connectivity.

## Local development

Install Rust stable, Bun, curl, OpenSSL, Python 3 and Xray 26.12.22 on PATH.
Use a private empty test directory for each instance.

```sh
export VEYRA_DIR=$(mktemp -d)
export VEYRA_RUN=$(mktemp -d)
export XRAY=$(command -v xray)
(cd backend && cargo test --locked && cargo clippy --all-targets -- -D warnings)
python3 scripts/loopback.py
(cd frontend && bun install --frozen-lockfile && bun run tsc --noEmit && bun run vite build && bun run playwright install chromium && bun test.mjs)
```

The loopback test uses temporary TLS credentials and a synthetic XHTTP endpoint that returns HTTP 403. No real subscription is needed. The browser test bridges React directly to the CLI using temporary test data.

## CLI

Pass JSON on stdin. Keep credentials out of argv, logs and version control.
For a local fixture, run from the project root.

```sh
cli=backend/target/debug/veyra
echo '{"links":"trojan://demo@example.org:443#DE"}' | "$cli" add
echo '{"name":"Primary","body":"trojan://example@example.net:443#FR"}' | "$cli" import
echo '{"name":"Primary","hours":0,"countries":["RU"],"exclude":["LTE","обход"]}' | "$cli" policy
echo '{"routes":{"block":["ads.example.org"],"direct":["direct.example.org"]},"preview":true}' | "$cli" routes
"$cli" list
"$cli" check
```

Use `subscribe` with name, url and optional device UUID. A device UUID is sent to the configured provider as identification headers. Only use trusted HTTPS providers. Use `refresh` with name or `due` for scheduled polling. Use `toggle` with id and boolean enabled, or `select` with id or "auto". Use `rollback` to swap snapshots and `run` to launch Xray in the foreground.

## OpenWrt preview

CI builds APKs for x86_64 and aarch64_cortex-a53 and a noarch LuCI package. Xray is an external dependency. Verify version compatibility before use. The initial package does not enable the service. Provision a catalog first and use `/etc/init.d/veyra start` in a test environment. The LuCI panel requires HTTPS for entering secrets. Store /etc/veyra and /var/run/veyra privately. Catalog and backup contain credentials in plain text with restricted filesystem permissions.

Parser and HTTPS client adapted from mavxa's MIT Podkop Hub. No router migration or production installation is performed by this repository.

## Isolated TProxy experiment

On a Linux machine with unprivileged user and network namespaces, nftables, TProxy kernel support, iproute2 and nsenter, run `bash scripts/netns.sh` after the backend build. The test creates a router and a LAN client in disposable namespaces and checks a plain HTTP request over TCP, transparently routed to a local XHTTP/TLS endpoint. The only intercepted destination is the documentation IP 192.0.2.1.

The experimental `VEYRA_TPROXY_BIND` variable adds a private IPv4 listener on port 12345 for this test. Never set it on a live router without ingress filtering. The CLI installs no nftables or policy routing rules. OpenWrt fw4 integration, UDP, IPv6 and recovery after loss of upstream connectivity remain unverified.
