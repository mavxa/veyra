# Veyra

Private OpenWrt proxy manager. Rust CLI, Xray-core, React and LuCI. MIT.
Pre-alpha for isolated testing. No Podkop dependency.

## Scope

- Local SOCKS on `127.0.0.1:10808`. Optional LAN mode uses an isolated nftables table. Default installations leave LAN traffic untouched.
- Manual VLESS and Trojan links, HTTPS feeds, Base64 and compatible Xray JSON. The parser reads legacy and flat settings. The generator targets Xray 26.12.22 and requires TLS or REALITY. Hysteria2, chains and nonempty advanced XHTTP extra objects are excluded from runtime generation.
- Automatic selection uses Xray leastPing for multiple eligible endpoints. Xray checks up to 66 endpoints concurrently if at least 128 MiB is available at launch. Larger groups and low-memory devices probe sequentially and can time out during startup. Pin a working server if needed. A pinned node takes precedence. Blocked domain suffixes win over direct routes. Other destinations use the proxy. Use SOCKS remote DNS to pass domain names.
- Identical link identities share an outbound and a switch. Per-source filters do not remove a separate manual copy. Changed credentials produce new identities. Use country or name rules to exclude rotating nodes.
- Configuration changes validate through Xray before atomic replacement. One previous catalog is retained. A catalog rollback is not an automatic connectivity rollback.
- The service polls scheduled feeds every 15 minutes while running. Use Apply in LuCI to restart the service after catalog changes. Xray process state and open sockets are separate from the saved plan.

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

## Optional LAN forwarding (lab)

Requires nft, kmod-nft-tproxy, ip-full, a trusted LAN interface accepted by fw4, and free policy table and preference 22085 and mark 0x5645. Disable competing transparent interceptors and flow offloading in the lab. Do not expose listener ports 12345/12346 to WAN. No firewall inputs are opened by the package.

Example /etc/config/veyra for an isolated test router with these exact LAN addresses:

```
config service 'main'
    option interface 'br-lan'
    option ipv4 '10.77.0.1'
    option ipv6 'fd77::1'
    option dns_redirect '1'
```

Omit ipv6 to leave IPv6 direct. Use a canonical ULA. With dns_redirect enabled, LAN TCP and UDP port 53 are redirected to the existing router resolver. This does not tunnel DNS or change encrypted DNS. The service probes that resolver and an HTTPS 204 endpoint through local SOCKS. Only a successful probe activates interception. Two failures remove interception, later success restores it. A 60-second nft lease also expires if supervision stops. **Fail-open** means traffic can leave directly. This restores default routing, not a previous proxy catalog. No kill switch. Remove the interface setting and restart to disable LAN mode.

The inet veyra table is independent of fw4. Counters reflect inbound intercepted packets and bytes since activation. Socket counts include listeners. Restarting Veyra interrupts connections.

## Linux lab checks

Run `bash scripts/netns.sh` with unprivileged user/network namespaces, nftables, TProxy kernel support, iproute2, nsenter, dnsmasq and dig. An isolated LAN client exercises transparent IPv4 and IPv6 TCP, IPv4 UDP via XHTTP and DNS redirect over UDP and TCP. The echo IP exists only inside this namespace. Run `bash scripts/guard-test.sh` to simulate failed health checks and verify cleanup. No changes are made to the host firewall.
