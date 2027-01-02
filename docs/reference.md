# Veyra reference

[English guide](../README.md) · [Руководство на русском](../README.ru.md)

Run shell examples from the repository root unless a router is specified.

## Scope

- Local SOCKS on `127.0.0.1:10808`. Optional LAN mode uses an isolated nftables table. Default installations leave LAN traffic untouched.
- Manual VLESS, Trojan, VMess AEAD (Base64 JSON), Shadowsocks AEAD (SIP002 or legacy Base64) and Hysteria2 links, HTTPS feeds, Base64 and compatible Xray JSON. The parser reads legacy and flat settings. The generator targets Xray 26.12.22 and requires TLS or REALITY for VLESS and Trojan. Hysteria2 accepts hy2:// and hysteria2:// with TLS and optional Salamander (obfs=salamander with a 4–256 byte obfs-password). Port hopping, certificate pinning and disabling verification are unsupported. HTTPUpgrade requires TLS.
- XHTTP supports auto, stream-one, stream-up and packet-up, including the splithttp alias. Accepted extra options are listed in backend/src/xhttp.rs. Nested downloadSettings and provider-defined chains are excluded. Server availability still depends on the network and provider.
- Automatic selection uses Xray leastPing for multiple eligible endpoints. Xray checks up to 66 endpoints concurrently with at least 128 MiB available at launch. Pools of 67–96 need another 2 MiB per endpoint above 66. Larger pools and devices below this memory budget probe sequentially and can time out during startup. Pin a working server if needed. A pinned node takes precedence. Blocked domain suffixes win over direct routes. Local SOCKS uses the proxy. Unmatched LAN connections use direct freedom. Use SOCKS remote DNS to pass domain names.
- Identical link identities share an outbound and a switch. Per-source filters do not remove a separate manual copy. Changed credentials produce new identities. Use country or name rules to exclude rotating nodes.
- Configuration changes validate through Xray before atomic replacement. One previous catalog is retained. A catalog rollback is not an automatic connectivity rollback.
- The service polls scheduled feeds every 15 minutes while running. Use Apply and restart in LuCI for a full reload. This interrupts all intercepted LAN flows, including direct routes. Xray process state and open sockets are separate from the saved plan.

## Local development

Install Rust stable, Bun, curl, OpenSSL, Python 3 and Xray 26.12.22 on PATH.
Use a private empty test directory for each instance.

```sh
export VEYRA_DIR=$(mktemp -d)
export VEYRA_RUN=$(mktemp -d)
export XRAY=$(command -v xray)
(cd backend && cargo build --locked && cargo test --locked && cargo clippy --all-targets -- -D warnings)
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

## Multiple subscriptions

Open **Subscriptions** in LuCI. Use **Add another subscription** to enter several names and links, then submit once. Each row has its own QR import, User-Agent and optional device UUID. Use a unique name (letters, digits, spaces, underscores and hyphens, up to 64 UTF-8 bytes). Up to eight named sources share the catalog alongside manual keys. The existing 2,000 profile and storage limits still apply.

Downloads run one at a time. A successful row is committed separately and cleared. Failed rows stay editable for retry. Verify the catalog before retrying after a lost RPC response. Undo reverses one change. Create a catalog backup in Diagnostics before a large batch. Each provider has independent refresh, preview, exclusions and removal. Unpin a server before removing its sole source. The last eligible server cannot be removed. Apply manual edits explicitly. Scheduled subscriptions have a separate [automatic update option](#guarded-live-updates).

**Lists → HTTPS lists** includes seven Geo-Aggregator presets. Review the displayed public source and refresh interval before saving. The same validation, rollback and size limits apply to custom URLs and presets.

## Local rule queries

Run as the Veyra service owner. Output can contain private routing policies. Neither command exposes outbound settings or subscription credentials.

~~~sh
printf '%s\n' '{"target":"video.example","device":"192.168.1.50"}' | veyra match
veyra dump
veyra decisions
~~~

The first two commands require a running Xray and use the active LAN snapshot, including exact Auto Detect overrides. A match describes rule priority and shadowed matches. Treat geoUnknown as unresolved. Dump returns ordered rules without local SOCKS or internal loopback rules. With tracing enabled, Logs shows up to 32 recent named decisions from the 256-entry one-minute ring, including reserve re-entry. Names are user-defined policy labels. The observer retains hashed addresses only. The existing per-target inspector returns at most eight records. Delivery and physical egress remain separate checks.

## OpenWrt service

CI builds APK and IPK packages for x86_64, aarch64_cortex-a53 and mipsel_24kc with a portable LuCI package. Xray is an external dependency. Verify version compatibility before use. The initial package does not enable the service. Provision a catalog first and use `/etc/init.d/veyra start` in a test environment. LuCI accepts subscriptions, keys and list entries over HTTP or HTTPS. Provider and remote list URLs still require HTTPS. Store /etc/veyra and /var/run/veyra privately. Catalog and backup contain credentials in plain text with restricted filesystem permissions.

Parser and HTTPS client adapted from mavxa's MIT Podkop Hub. No router migration or production installation is performed by this repository.

## Optional LAN forwarding

Requires nft, kmod-nft-tproxy, ip-full, a trusted LAN interface accepted by fw4, and free policy table and preference 22085 and mark 0x5645. Disable competing transparent interceptors and flow offloading in the lab. Do not expose listener ports 12345/12346 to WAN. No firewall inputs are opened by the package.

Example /etc/config/veyra for an isolated test router with these exact LAN addresses:

```
config service 'main'
    option interface 'br-lan'
    option ipv4 '10.77.0.1'
    option ipv6 'fd77::1'
    option dns_redirect '1'
```

Omit ipv6 to leave IPv6 direct. Use a canonical ULA. With dns_redirect enabled, LAN TCP and UDP port 53 are redirected to the existing router resolver. This does not tunnel DNS or change encrypted DNS. The service probes that resolver and an HTTPS 204 endpoint through local SOCKS. Only a successful probe activates interception. Two failures remove interception, later success restores it. A 60-second nft lease also expires if supervision stops. **Fail-open** means traffic can leave directly. This restores default routing, not a previous proxy catalog. See the [optional outage policy](#lan-outage-policy) for limited blocking. Remove the interface setting and restart to disable LAN mode.

The inet veyra table is independent of fw4. Counters reflect inbound intercepted packets and bytes since activation. Socket counts include listeners. Restarting Veyra interrupts connections.

## Linux lab checks

With sing-box in PATH the same lab also tests `veyra sing-box-run` against inspector decisions. It resolves a test proxy through dnsmasq, checks TCP and UDP over both IP families, verifies DNS redirect, and exercises loss and recovery of a bound interface. A bound route uses the selected interface even when another route reaches the same IP. The lab also tests lease blocking, renewal, network cleanup and restart. The CLI enables TProxy only for the supplied `VEYRA_TPROXY_BIND` (private IPv4, port 12345) and `VEYRA_TPROXY6` (ULA, port 12346). It does not install firewall rules, configure DNS or manage the lease. Keep this preview in an isolated namespace. The mixed listener on localhost still proxies unmatched requests. LAN defaults to direct. Domain rules use sniffed names when visible. Only leastPing groups are translated to URLTest. Reserve groups, custom group resolvers and group fail-open are rejected.

Run `bash scripts/netns.sh` with unprivileged user/network namespaces, nftables, TProxy kernel support, iproute2, nsenter, dnsmasq and dig. An isolated LAN client exercises transparent IPv4 and IPv6 TCP, IPv4 UDP via XHTTP and DNS redirect over UDP and TCP. The echo IP exists only inside this namespace. Run `bash scripts/guard-test.sh` to simulate failed health checks and verify cleanup. No changes are made to the host firewall.

## Selective routing

LAN traffic is classified locally by Xray TProxy. Blocked domains take priority, followed by direct domains, direct device IPv4 addresses, explicitly proxied devices, server groups, interface lists, then default proxy suffixes and destination IP/CIDR lists. Everything else goes direct. Reserve device addresses in DHCP. Private and local destinations bypass interception. The local SOCKS endpoint is explicitly proxied and is used to measure proxy health. LAN counters include locally classified direct traffic and are not subscription usage.

The Podkop import button merges a snapshot of main user domains, user subnets and compatible community lists into a draft. It requires the existing Podkop UCI section, curl and sing-box for SRS conversion. Review before saving. There is no automatic list sync. Domain detection relies on HTTP Host, TLS SNI and QUIC sniffing. Hidden names, including ECH, may require IP rules. This is not FakeIP DNS. Never start both LAN interceptors.

Interactive tests use enabled servers matching the current filters, even while a single server is pinned. Auto batches five at once. All batches use a second HTTPS request on a reused connection when available. Enabled favorites are checked each sweep even when pinned. The startup switch changes boot behavior without restarting live connections.

The stable selector probes in groups of 1, 3, 5 or 10, retaining 12 samples per node in runtime storage. Every sweep ranks the latest five samples by mean delay, jitter and failed requests. Two consecutive failures remove the node from consideration until recovery. Healthy choices have a five-minute hold by default and require the same challenger to win two consecutive sweeps. Its weighted score must improve by both 15% (configurable from 5% to 30%) and at least 5 ms. Two consecutive failures bypass the hold and confirmation. The dashboard shows the last decision for the current Xray process. If no candidate remains, Xray resumes leastPing. Manual pinning disables automatic ranking. Probes use gstatic and consume traffic. The dashboard checks proxy exit IP and country through Cloudflare trace while running. The local RoutingService listens on 127.0.0.1:10990 for automatic groups only.

Server flags use bundled flag-icons (MIT). Filters and collapsed groups are local to the current browser origin.

### Favorites

Starred servers appear in a separate collapsible group. Stars and pool mode are saved on the router. Existing browser stars are imported on the first favorites change or manual feed refresh in that browser. Choose a pool in Settings and apply the catalog to restart Xray.

When credentials rotate, refresh matches nodes within the same source by protocol, host, port, transport and security mode. Shared endpoints also need a unique matching label. Stars, disabled switches and server group membership follow the match. If another source or manual key still uses the original ID, it keeps its settings and an existing pin stays on it. Otherwise a pin follows the replacement. Neither list position nor a display name alone can transfer a preference.

If a previous version left missing stars, use **Servers → Restore favorites** before making further changes. This compares the current feed with the one previous catalog snapshot and only replaces missing favorite IDs with matching ones. A successful save rotates that snapshot as usual. If the previous feed is gone or the match is ambiguous, re-star the intended node manually.

- All equally keeps normal ranking.
- Prefer favorites multiplies mean delay by 0.85 for starred candidates during stable ranking. Failure penalties, jitter, the switching threshold and the hold time stay unchanged. Initial Xray leastPing and recovery before a stable choice do not apply the discount.
- Favorites only limits automatic routing to enabled starred nodes. Removing the last viable favorite is rejected. Manual connections still take precedence and interactive tests can check other enabled servers.

### Route lists and stability

In automatic mode, expand **Pool changes** to see additions and removals before applying the catalog. Test new servers runs batched HTTPS probes through the saved candidates, independently of server filters and the selected service test. Existing measurements stay visible until replaced. A warning identifies an active node due to leave the pool. Nodes no longer in the catalog are identified by an abbreviated ID. Probes do not apply the catalog.

Settings → Test new subscription servers enables opt-in HTTPS checks of pending online subscription nodes. The background worker processes up to five per sweep within the configured parallel limit, prioritizes unmeasured nodes, and skips results younger than one hour. Favorites retain their separate schedule. The worker must be running the updated script (after upgrade, the old worker may continue until service restart). No automatic catalog activation.

Stable selection promotes a challenger only after a successful measurement in the current sweep. Skipped batches do not count as failures. A sweep with no new results leaves the current choice alone. If Xray restarted or a live routing change still awaits confirmation, the worker retries instead of changing the selection.

Run `python3 scripts/pool-test.py` with Xray on PATH to verify staged replacement on loopback. The test replaces the selector, rolls back and retries while keeping both generations connected. Removing an outbound immediately terminated established TCP on Xray 26.12.22.

After a debug build, run `bash scripts/pool-lan.sh` on Linux with Python 3.12+, Xray, OpenSSL, curl, jq, nftables and unprivileged user, network and mount namespaces. The fixture runs a local HTTPS subscription, Xray, two LAN protocols and the real guard. It checks that new traffic changes servers and established TCP and UDP keep their original upstream addresses and ports through a rollback. Repeat with `POOL_FAILURE=interrupted`, `disabled`, `opt-out`, `probe` or `direct` to test an interrupted switch, opting out after or during verification, an unreachable candidate and a guard request routed directly.

Use `POOL_FAILURE=busy` to hold the catalog lock through the rollback timeout. The `respawn` and `interrupted-respawn` cases kill Xray twice, verify new TCP and UDP traffic through the last confirmed pool and check that an explicit start still applies the downloaded catalog.

Connect, Auto-select and Save and apply without restart send the saved routing table to the running Xray RoutingService. Existing streams keep their original path. This requires a running automatic pool with stable selection enabled at startup and matching loaded outbounds. Changing the pool, adding interfaces or starting with a single pinned node can require a full restart. LuCI saves the selection and prompts for a separate restart when live reload is unavailable.

Domain rules match the apex and subdomains. `example.org` and `*.example.org` are equivalent and stored once within each field. Rules do not create DNS records.

Upload a plain text file in Lists. Use a domain, IP or CIDR per line. Blank lines and # comments are ignored. Uploaded lists and Podkop community snapshots are stored independently from manual entries. Removing a list preserves manual duplicates. Save the draft, then apply to restart Xray. The normalized routing JSON must fit in 4 MiB, including up to 256 lists and 100,000 routing entries. All limits apply together. LuCI transfers large rules in 32 KiB pages using a private RAM directory. Concurrent uploads can supersede each other. Incomplete or stale drafts never replace saved rules.

Stability shows up to 12 recent HTTPS probes. Bar height represents latency relative to the slowest sample on that server. Red bars are failures. The percentage is successful requests, not network packet loss. Hover for timestamps.

Shadowsocks links support AES-128-GCM, AES-256-GCM and ChaCha20-Poly1305 without plugins. VMess uses AEAD with alterId 0. Shadowsocks 2022 supports a single standard Base64 key with 2022-blake3-aes-128-gcm (16 bytes) or 2022-blake3-aes-256-gcm (32 bytes). Percent-encode reserved characters in the key. Old non-AEAD VMess is unsupported.

### Per-server connections

Open **Servers → Edit** on an enabled profile. Identical profiles in multiple feeds share settings. Save, test the node, then restart Veyra to activate the changes. A restart interrupts intercepted streams. Automatic selection uses separate measurements of the running configuration.

- Choose one independent first hop for a TCP, WebSocket or HTTPUpgrade endpoint. Pin the final server to use that chain consistently. Otherwise the first hop can also be selected on its own. A missing required hop prevents activation. Clear the connection settings to release the dependency, including on disabled or missing profiles.
- TLS and REALITY profiles can override their fingerprint where supported. Mux is opt-in for compatible VMess, Trojan and VLESS profiles without a flow, with 2, 4, 8 or 16 streams. The peer must support it.
- Optional TLS ClientHello fragmentation is limited to unchained TLS on TCP, WebSocket or HTTPUpgrade. Hysteria2 without obfs can send a single 32–64 byte UDP noise packet. The defaults leave both off. Test server compatibility before applying.
- Back up the catalog before changing connections. A catalog with overrides uses a versioned source map. Older releases must reject it to avoid silently dropping a required hop. Restore the earlier snapshot or explicitly reset all overrides before downgrading. Run rollback.sh --check first.

Run python3 scripts/chain-test.py with Xray on PATH. The isolated fixture permits the final Shadowsocks endpoint only through the configured SOCKS5 proxy. The loopback modes salamander, ss2022-128, ss2022-256, fragment and noise exercise the corresponding client settings.

### Server groups

In Routing, add a list, create a group, select its lists and servers, save and apply. Each list has one owner. Move a group up to give it precedence for overlapping destinations. LAN order is block, direct, device overrides, ordered groups, ordered interface lists, default proxy lists and finally direct. Local SOCKS continues to use the main selection.

A manual pin temporarily overrides all groups. Favorites-only restricts the available members. By default, without a reserve, Xray blocks a group with no eligible members and uses a single member directly. Multiple members use native leastPing, leastLoad, random or roundRobin. With the standard Xray observatory, leastLoad randomly distributes new connections among up to two healthy nodes with the lowest observed delay. It does not measure remote CPU or available bandwidth. The stability override and favorite discount apply only to the default balancer. Router-wide fail-open still applies if LAN interception stops.

To add a reserve, create another group and choose it in the primary group’s **Reserve group** field. Give it distinct servers. A reserve can serve multiple primary groups without owning lists. Unlink it before renaming or deleting it. Reserve chains are rejected.

If no primary members are eligible, matching traffic goes to the reserve immediately. Otherwise Xray decides based on its health checks (3 minute interval by default). New connections return to the primary when it recovers. Existing sessions are not migrated. By default there is no direct bypass while interception is active. Routing → Allow direct fallback for all groups explicitly permits direct egress after both tiers fail, exposing the regular WAN IP. This setting covers named groups only. It does not change manual pins, the default pool, explicit block rules or the router-wide LAN guard. It is not a kill switch.

Settings → Health checks separates the LAN guard from Xray checks (1, 3, 5 or 10 minutes) and stable selection for the default pool. Stable selection waits 1, 3, 5 or 10 minutes between sweeps (default 5), times out each background HTTP request after 2, 4, 6 or 8 seconds (default 4), and holds a healthy selection for 1, 5, 10, 15 or 30 minutes. Sweep duration adds to the interval. Short intervals increase CPU and traffic. Save and apply the catalog to restart with the new settings.

Run `python3 scripts/failover.py` after a debug build with Xray on PATH to test failure and recovery in a Linux network namespace. The offline test uses a one-second interval. Repeat with `TEST_DIRECT=1` to verify direct fallback during a total outage.

Use Diagnostics → Route inspector to compare the saved catalog and the running Xray rules. Enter either a host name or an IPv4/IPv6 address and optionally a source device IP. The result simulates LAN matching after interception. It does not resolve domains, send test traffic, or verify a particular connection. Expand shadowed rules to see later matches for the same input, excluding the default catch-all. This check is scoped to the entered target and optional device.
Use **Check with DNS** for a separate, read-only A query via the router resolver. Veyra follows at most eight CNAME links present in that response, rejects loops and conflicting aliases, and shows saved and running rule matches for each name. Alias matches do not override the original domain or create any IP rules. DNS flattening can hide aliases. With bind-dig installed, the inspector also compares up to 16 IPv4 addresses with saved and running rules. The shortest TTL along the alias chain limits each result. The open inspector tracks at most 256 unexpired address associations in memory and flags IPs shared by checked hosts. This does not capture LAN queries or change routing. Without dig, BusyBox nslookup still supplies aliases.

The inspector defaults to router DNS. For a single A lookup you can explicitly select Cloudflare or Google over DoH or DoT. This sends the hostname directly to that provider and bypasses local DNS filtering for the test. The choice resets after submission. These probes require bind-dig with the selected transport. They use fixed bootstrap IPs and verify TLS hostnames, with no plaintext fallback. The displayed duration includes starting dig. No network-wide DNS settings are changed.

DNS check history is off by default. When enabled in the inspector, the last 50 manual DNS checks retain only the time, end-to-end duration, success flag and A/CNAME counts in component memory. Disabling history or leaving Diagnostics discards the samples. No LAN DNS logging is enabled. Diagnostics checks the first IPv4 loopback resolver on port 53 owned by AdGuard Home and listed by the first dnsmasq UCI section. A dash means no supported forwarder was found.

The separate Compare HTTPS button resolves a public hostname on the router and normally sends HEAD / directly and through local Xray SOCKS to the same IPv4 address. It reveals the hostname to both paths, ignores the device field, sends no cookies, follows no redirects and never edits rules. HTTP status differences can reflect server policy. Recent HTTPS probe failures are listed in Diagnostics with time, node and failure category.


With the local RoutingService enabled (stable selection on), the inspector requests a snapshot of leastPing or leastLoad candidates from Xray for the matching group. It follows one reserve tier. Random and round-robin API results can include unavailable members, so only the strategy is shown. Existing connections may use different nodes. To exercise each strategy in the offline test, set `TEST_STRATEGY` to `leastPing`, `leastLoad`, `random` or `roundRobin`.

**Compare with saved rules** shows draft additions and removals against the catalog loaded in this tab, including interface and group priority changes. Editing the draft clears the preview. The running configuration may differ until you apply the catalog.

In Routing, choose **Check overlaps** before saving. The browser checks the draft locally without sending it to the router. It compares domain suffixes and IPv4/IPv6 ranges across enabled lists and manual entries. The first row wins for the shared destination range. A narrower high-priority exception leaves the rest of the broader rule intact. Repeated coverage with the same destination policy is listed separately. Search by address, file or group. Changing the draft clears the result.

The audit flags devices in both direct and proxy lists. It compares source addresses separately from destinations. Use the inspector for an individual device and target combination. A pin temporarily ignores group order. Backend validation still runs on save.

Use Routing to search, edit or disable an uploaded list. Disabling a list preserves its contents and group assignment. Manual duplicates remain effective. Importing Podkop again replaces same-name list contents and preserves the disabled flag, interface binding and list order.

### Recent Xray decisions

Enable **Show recent Xray decisions in the inspector** in Settings and restart. In Diagnostics, check the exact domain or IP using **Check route**. The rule simulation remains separate from the last eight matching Xray decisions in the previous minute. Recheck to refresh. The snapshot covers all clients, including local SOCKS connections. The device field also filters observed decisions by LAN source IP. Entries without an identified source are excluded from filtered results.

The optional reader consumes Xray info output through a private pipe independently of Auto Detect. It holds at most 256 records in memory, keyed by randomized destination hashes. A private Unix socket serves exact matches. No raw lines, paths or client addresses are saved by this feature. A LuCI administrator can still check for a known destination. Traffic bypassing Xray is invisible.

The inspector matches Xray's TCP endpoints to an outgoing SYN observed by the kernel. For compatible proxy transports the observer adds a freedom dialer to associate one Xray request ID with the outer TCP socket. **Tunnel TCP SYN** names the local interface used for the handshake. It does not describe the remote proxy's exit network. Tunnel sockets cannot be reset through the inspector. Shared transports, XHTTP, REALITY, custom socket options and chains keep their original dial settings. UDP, ambiguous matches, missed events and unsupported transports show an unconfirmed interface.

### Interface routing

In Lists, expand an uploaded list and choose a Linux network device under List destination. Assign either a server group or an interface. The selector excludes loopback and the configured LAN device. Choose an existing routed device such as a configured WireGuard tunnel. Veyra does not create interfaces, routes, firewall permissions or DNS policies. Selecting a physical WAN sends matching connections outside the proxy. The router must already have working routes for that device and accept replies on it.

Use Move up/down to resolve overlapping interface lists. Pins override server groups only. The rule simulation reports the configured binding. Recent Xray decisions can also show which bound outbound was chosen. Missing devices retain their assignment. During active interception, a failed bind does not select another proxy. If the LAN guard disables interception, ordinary system routing applies. Test in isolation with `bash scripts/netns.sh` after a debug build and with Xray on PATH. The reset action is offered only for a direct or interface-bound TCP event with a process-owned socket cookie and inode. It requires an explicit confirmation and rechecks the cookie before sending `SOCK_DESTROY`.

## ARM64 rollback checks

On an OpenWrt aarch64_cortex-a53 router with Veyra installed, run `sh scripts/arm64-upgrade-test.sh /tmp/r43 /tmp/r44` with a trusted package pair and SHA256SUMS in each directory. It uses a private tmpfs copy of APK metadata and synthetic catalogs. It exercises the package manager and Xray configuration validation without activating services. It does not simulate power loss, boot, or an interrupted flash write.

For a real downgrade, keep one trusted pair in a private directory with `rollback.sh` and `packages.sha` containing only their two SHA256SUMS lines. Run `sh rollback.sh --check` there first. It verifies both files and checks the current catalog with the target binary. In particular, r43 rejects 129 lists allowed by r44. Preserve the current catalog and review any incompatible rules before proceeding. Running without `--check` repeats validation and installs the pair, preserving an optional `network.local` override. It does not restore an older catalog or restart Xray.

## Release packages

See [installation and upgrade notes](../README.md#installation) for the OpenWrt package pairs and the separate experimental Entware CLI.

Open Services → Veyra in LuCI. Keep an independent SSH session and a private copy of /etc/veyra and /etc/config/veyra. Back up any local package file modifications before upgrading. Keep LAN off until the local SOCKS test works. Do not combine with another transparent proxy. A service restart interrupts existing LAN flows. The LAN guard releases interception on repeated failed checks, so traffic can go direct.

- Subscriptions supports HTTP CONNECT and SOCKS5 URLs with optional percent-encoded credentials. Both proxy hops are plaintext. HTTP CONNECT is TCP only. Subscription creation accepts an optional User-Agent and HWID. QR image import requires browser BarcodeDetector support. Recognition stays in the browser until form submission. Refresh preview is read-only and a later refresh downloads again.
- Diagnostics can save one private router-local catalog snapshot independent of the previous-change undo slot. Restore validates with Xray and leaves the running process alone. This is not a full router backup. Keep free flash for the snapshot and temporary writes.
- Routing accepts up to 64 scheduled HTTPS lists, one domain or IP prefix per line with optional # comments. No redirects. Polling runs every 15 minutes while Veyra runs. Invalid updates leave the previous list in place. Refresh replaces list contents and preserves source devices, group membership and interface. Apply reviewed changes separately.
- Device selectors match the whole source address or subnet independently of list destinations. Global block and direct domains win. Only RFC1918 and ULA source ranges are supported. Reserve DHCP addresses. Device byte counts cover current tracked connections where conntrack accounting is available, not billing totals.
- Stable selection checks the last five probes. After two consecutive failures the selector requires two successes to recover while the failures remain in that window. Xray may still choose a node independently when no override is available. The favorites profile requires Prefer favorites. Streaming penalizes failures without testing bandwidth. Diagnostics retains 64 automatic selection events in RAM.
- Service checks issue HTTPS HEAD requests in batches of up to five. HTTP status only describes the requested endpoint. No user login or media playback is tested. These requests do not feed the latency ranking.

## Guarded live updates

The LAN guard keeps the last running routing table in RAM until a DNS (if enabled) and HTTPS probe succeeds after a live switch. Repeated probe failures request a restore of that table before the normal direct fallback. A generation check discards stale results. A restored runtime leaves the saved catalog intact for review. This covers compatible live route changes only, not service restarts, invalid external dependencies or every individual destination.

Automatic activation of scheduled HTTPS list updates is off by default. When enabled in Settings, it requires active LAN interception, the control API, matching pre-update routing and compatible loaded nodes. The same guard checks the result. A mismatch leaves changes saved for review.

**Apply scheduled pool updates after testing servers** is a separate opt-in setting. Save it and restart once to enable HandlerService on the local Xray API at `127.0.0.1:10990`. Only use this on a trusted router. Local programs with API access can read outbound credentials and change handlers. Turning the setting off stops scheduled activation immediately. Restart to remove HandlerService.

The scheduler requires a healthy LAN, automatic selection, at least two nodes, no groups or chains, and a running pool matching the catalog before refresh. It checks each addition and the fallback through HTTPS, then rechecks the catalog, live configuration, process and opt-in. If a direct, block or unresolved GeoSite rule could intercept the guard request to `www.gstatic.com`, the update stays saved for manual review.

Xray admits new connections through an explicit selector. The previous handlers stay loaded until restart so established TCP and UDP can finish on their own. This also means retired servers can still receive observatory probes. Each update can add at most five nodes. The process can retain up to 96 nodes in total, including at most 16 retired nodes. Reusing a retired ID, exceeding a limit or changing a loaded transport requires a manual restart. A failed check or interrupted switch restores the previous routing and favorites while preserving the downloaded catalog. Scheduled list downloads wait for the next poll when the guard is checking a pool change.

If the catalog is busy, the guard remembers which update it rejected and retries rollback before probing again. With scheduled pool updates enabled, an automatic procd respawn uses the last confirmed pool in RAM. A core exit interrupts existing connections. An explicit service start or router reboot loads the saved catalog, so review pending changes before restarting.

## Optional Xray geodata in r30

Routing accepts geosite:youtube and similar category names in domain fields, and geoip:de in IP lists. Install v2ray-geosite or v2ray-geoip from your signed OpenWrt repository only if you intend to use these rules. Check free space first. The packages in the test image require around 2.3 and 22 MiB respectively. Veyra uses /usr/share/xray when present and respects XRAY_LOCATION_ASSET. Xray validates category availability before writing. Neither the inspector nor the overlap audit expands the databases. Alternatively use Routing → GeoSite · GeoIP to download private Veyra copies into /etc/veyra-geo. This uses the OpenWrt apk feeds and keys in an isolated tmpfs root, without running package scripts or replacing system packages. Requires a valid catalog. A manual download needs at least 13 MiB of free flash for GeoSite or 36 MiB for GeoIP, plus temporary RAM. Veyra validates the candidate against Xray and the saved and running configurations before switching files. Rollback swaps back to the prior file or system default if still compatible. Daily updates are opt-in, run from the 15-minute refresh job for managed files only, and pause on rollback. Restart Xray to load changed database contents. An explicit XRAY_LOCATION_ASSET override takes precedence. Remote TXT lists cannot introduce new database references.

### Traffic statistics

Enable traffic accounting in Settings and restart Veyra once. The Statistics tab samples Xray outbound counters on demand and every five minutes. It counts traffic through node outbounds, including probes, without collecting destination names. Direct traffic is excluded. Shared nodes count once. Source labels reflect the current catalog. Totals cover the current hour, 24 or 168 hourly buckets, including the current hour. Deltas belong to the sampling hour and unsampled bytes can be lost when Xray stops. This is an estimate, not a provider quota. RAM history is capped at 16,384 node-hour records and cleared on router reboot or starting with accounting off.

### Additional checks

On OpenWrt with jq and BusyBox time, run `sh scripts/catalog-bench.sh` to measure synthetic catalog reads in a temporary directory. It checks 100, 500, 2000 nodes and rejection of 2001. It never starts the proxy engine.

After building the frontend, run `bun theme-test.mjs /path/to/luci-static` in the frontend directory with a local copy of the Bootstrap, mavxa, Vantage and Glass theme stylesheets. Run bun accessibility.test.mjs for keyboard focus and accessible names in Chromium with mock LuCI responses in Russian and English. This does not test speech output or physical iOS devices. The theme test checks font-independent layout width, colors and keyboard navigation at 390px and 1440px with the opposite OS color preference. No router login or subscription is needed.

### Hybrid interception

Enable Hybrid interception in Settings (UCI `veyra.main.hybrid=1`). Apply and restart once to change modes. It is off by default. After the usual LAN, DNS, NTP, local and QUIC exceptions, nftables sends matching proxy/group/interface destination networks and source devices to Xray on any port. When non-direct domain rules exist it also sends TCP 80/443/8080/8081/8443 and UDP 443/8443 for Host, TLS or QUIC inspection. Xray retains final rule precedence. Other flows stay on the normal firewall and WAN path. LAN traffic counters cover intercepted packets only.

Domain-only rules on other ports require an additional IP or device rule. Encrypted or absent server names may prevent domain detection. Domain blocks and GeoIP destination categories conservatively disable the shortcut. Unsupported LAN address families remain outside interception. A mode change or a change to the matching networks can interrupt affected sessions. Full restarts still interrupt intercepted sessions. Hot routing updates and guard rollback refresh only the classifier, without flushing conntrack.

### Auto Detect (experimental, disabled by default)

Enable Auto Detect under Settings and restart once with LAN interception enabled. In Routing, refresh Auto Detect to see saved exact host rules. Remove a rule or copy a host into the proxy or direct draft and review before applying. Draft domains also match subdomains. In Diagnostics, select a host from the event log to inspect its current route using the optional device IP. A manual Direct or Block rule takes precedence. Confirmed Auto Detect changes are saved in /etc/veyra/auto-detect.json, separately from the subscription catalog. This file contains plaintext domain names. Only changed sets are written. A router reboot restores the last confirmed list when detection and LAN interception are enabled. Disabling detection keeps the file but stops applying it. Recovery skips automatic rules. Unconfirmed changes are discarded on restart. Manual policies still take precedence.

The observer queues up to eight distinct pending candidates after receiving them from the log reader. Checks start at least ten seconds apart, with a five-minute cooldown per host. Bursts can still overflow the bounded input channel or queue. An HTTP denial inside a successful TLS session is invisible to the router unless a separate probe is triggered. A 403 on both paths provides no evidence the proxy would help. The inspector explains this result for manual HTTPS comparisons.

For sub.omniai.cc the probe fetches /register without query parameters. For app.devin.ai and octavius.ai it fetches /. Both automatic checks and manual comparisons inspect at most 16 KiB of decoded headers and HTML for explicit region denials in the title or first heading. Other probes check headers only, including explicit X-Error-Code values. No browser cookies or paths are intercepted. Entries stay until removed or superseded by manual routing.

The observer consumes Xray info output through a local pipe. It correlates direct TCP 443 destinations with failed dials and connection resets. It does not record raw lines. For app.devin.ai a direct connection triggers a regional HTTP 403 check. For octavius.ai it checks for a same-host HTTPS redirect to the exact unavailable page. Ordinary login redirects do not trigger this rule. After routing changes reopen the original URL, as refreshing the unavailable page will keep showing the denial. By default, diagnostics retain the last 500 exact rule changes (timestamp, action, hostname) in RAM. It tests a public IPv4 address over HTTPS twice directly and once over local SOCKS5, without cookies, redirects or disabling certificate verification. Only two qualifying failures and a 2xx/3xx via proxy allow a rule. The proxy learns the tested destination. No IP ranges are added. At most 2,000 names can be active. A successful direct request does not delete a saved rule. New probes are rate limited, so simultaneous failures can be missed.

This is a reachability heuristic. Geographic restrictions, congestion and server policy can produce similar results. DNS-only failures, hidden hostnames, QUIC-only traffic, private destinations and errors that never reach Xray are not detected. Requires compatible Xray log messages, a healthy guard and the local routing API. Use the existing manual lists for deterministic policy.

### Overview

Overview shows the six most recent connection changes, Auto Detect updates and current startup rollback from the router's runtime files. Times use the browser's time zone. A single missed watchdog probe does not count as an outage. Servers shows the loaded pool, pending changes and ranking details. The tree in the bottom-right corner of the connection card toggles holiday decorations for this browser. Reduced motion keeps the lights steady and disables falling snow.

### Guarded restarts

LuCI validates the configured Xray listeners before restarting. When restarting a healthy, intercepted LAN with LAN still enabled, Veyra keeps the last running Xray configuration and preferences in private RAM. A process under procd checks that the new core survives and the LAN guard reports active within 45 seconds. The supervisor allows the old listener to exit before starting the candidate. Launch and recovery retry a busy catalog lock for up to three seconds. On failure the supervisor records the time and stage (preparation, process exit, service respawn or health timeout) and tries the previous engine configuration, including previous servers and routing rules, even if the browser closed. The new catalog stays saved. The first LuCI settings save under the current Xray process keeps one private RAM snapshot of /etc/config/veyra. A failed trial restores that file only if it still matches the last LuCI save and there are no pending UCI edits. The dashboard reports a skipped restore. Restart after reviewing the catalog to reload startup-only options in all workers. Temporary Auto Detect entries reset. Explicit Stop cancels the trial.

Recovery does not undo unrelated OS or firewall changes, protect a first start or reboot, or guarantee internet access during an upstream outage. By default the LAN guard releases interception on repeated health failures. Check the dashboard and Diagnostics after a rollback. A full restart interrupts intercepted connections. Run `sh scripts/trial-test.sh` for supervisor scenarios and `sh scripts/recovery-test.sh` with Xray on PATH and network namespaces available for a real failed process.

### DHCP traffic history

Enable traffic statistics and open Devices → DHCP clients. Alongside current conntrack bytes, the current hour, day and week estimates retain measurements after connections close. It counts both directions of observed IPv4 TCP and UDP sessions by DHCP MAC, including direct traffic. The first observation includes existing counters. Sampling runs every five minutes and on statistics requests at most once per 30 seconds. Short flows between samples and offloaded traffic can be missed. This is not a billing meter.

Requires conntrack accounting and DHCP leases. Veyra keeps up to 168 hourly buckets with 16,384 device-hour entries overall, up to 256 devices per bucket and 4096 current flow fingerprints in RAM. It skips overloaded snapshots and flags partial data. No destination addresses or ports are written to the history. Turning off statistics and restarting the service clears this file.

### XHTTP stream-up verification

Run `VEYRA_TEST_MODE=stream-up VEYRA_TEST_REALITY=1 python3 scripts/loopback.py` with Xray on PATH for a synthetic REALITY server backed by a second local TLS listener. The expected HTTP 403 comes from the test server. No subscription is required.

On 2026-12-29, Xray 26.12.22 returned the expected response on a remote fixture over SSH loopback forwarding with 1, 5 and 10 concurrent requests for both TLS and REALITY (32/32). This exercises the transport and excludes a public inbound path. The two enabled subscription profiles passed individually and together on Cudy. A separate local REALITY fixture timed out even with a single request using an OpenSSL origin. Replacing the origin with Xray TLS passed repeatedly. The earlier provider timeouts cannot be attributed to concurrency alone. The provider-side cause remains unknown.

### ARM64 resource checks

On Cudy running r49, `sh scripts/arm64-memory-test.sh` verified 100 reads of a synthetic 2000-node catalog with a 32 MiB address-space cap per CLI process. A forced 4 MiB limit aborted an import. The catalog hash remained intact and the same import succeeded without the cap. The test only uses temporary state and stops if available system RAM drops below 64 MiB. Do not apply these limits to Xray.

On the same router there were 36 consecutive nonempty hourly traffic buckets across service versions. The current Xray instance had been running for over nine hours, with peak RSS around 167 MiB. Its PID and live configuration stayed unchanged through the stress test. LAN DNS and HTTPS passed afterwards. This does not establish a minimum RAM size or simulate a kernel OOM kill of the running service.

### Router limits

Settings → Router limits controls list count (1–256), total manual and list entries (1–100000, including disabled lists), Auto Detect domains (1–2000), Auto Detect events (1–500), and probe history (5–12 samples per node). Defaults are the maximum values. The limits apply to this router. Existing oversized catalogs can still be read, reduced or restored. New or refreshed lists cannot increase a count past the selected cap. Below 32 MiB MemAvailable the backend pauses growth and new detections. This threshold is an admission check and cannot guarantee enough memory for every configuration. History limits apply on subsequent writes.

Resource presets change the draft until you save. You can edit any value independently. The profile is inferred from the six saved values and does not affect the scoring profile, routes or enabled services.

| Profile | Parallel checks | Lists | Entries | Detected domains | Events | Samples per server |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Economy | 1 | 64 | 20000 | 250 | 50 | 5 |
| Balanced | 5 | 128 | 50000 | 1000 | 250 | 8 |
| Performance | 3 | 256 | 100000 | 500 | 50 | 5 |
| Full | 10 | 256 | 100000 | 2000 | 500 | 12 |

The initial recommendation is a heuristic. Economy is suggested below 224 MiB total RAM, 64 MiB available RAM or 16 MiB free on the catalog filesystem. Performance requires at least 448 MiB total, 128 MiB available and 64 MiB free, respectively. With the same total RAM and storage requirements, Full takes precedence at 192 MiB available RAM or more. Recommendations never override saved settings. Other measured configurations get Balanced. These thresholds do not guarantee throughput or cap the proxy engine's memory. Performance prioritizes short histories while allowing large rule sets.

### Group failover history

Diagnostics shows the last 64 observed changes in named leastPing and leastLoad groups. Xray checks candidates independently. The monitor polls the loopback API every 30 seconds, retains group names and candidate IDs in RAM and distinguishes primary, reserve, block and direct outcomes. It does not record flow destinations. Missing API data is not treated as an outage. Fast changes between polls may be missed. Random and roundRobin do not expose reliable selected candidates through this API and are omitted.

After upgrading, the next service restart starts the new monitor and updates the Auto Detect observer. Schedule the restart when losing existing proxy connections is acceptable.

### Phobos and OpenWrt adapters

Veyra consumes an existing adapter. It does not execute installation links from feeds.

- [PhobosWG](https://github.com/Ground-Zerro/Phobos/blob/main/src/server/phobos/templates/router-configure-wireguard-openwrt.sh) uses a WireGuard device with automatic allowed-IP routes disabled. Verify the device route and return path first, then select the actual kernel device as a list destination. Leave the router default route intact.
- [Phobos SOCKS5](https://github.com/Ground-Zerro/Phobos/blob/main/src/server/phobos/templates/router-configure-socks5-openwrt.sh) requires its own transport process. Use its loopback upstream listener as a manual authenticated SOCKS5 node. The remote masked port and the local transparent redsocks port are unsuitable. Avoid running the transparent redirect alongside Veyra as both may intercept the same traffic and use port 12345.
- For other netifd tunnels use the same device binding. For local proxies use a manual SOCKS5 or HTTP entry. Keep credentials out of shared lists. HTTP CONNECT covers TCP only.

The adapter boundary is tested by scripts/netns.sh (separate egress device) and scripts/loopback.py (authenticated SOCKS5 and HTTP). These tests do not exercise a remote Phobos deployment. No bundled transport daemon or service installer is planned.

### LAN outage policy

Settings → Block intercepted traffic on proxy failure is off by default. After Apply and a healthy startup, enabling it drops intercepted TCP/UDP on repeated check failures or expiration of the 60-second lease. A successful check renews the lease. Hybrid mode keeps unrelated direct traffic outside the block, but inspected web ports may also carry direct sites. Full interception can block most internet access.

This policy requires the Veyra nftables table. It cannot cover early boot, service stops, firewall removal or unsupported address families. Local destinations and DNS exceptions remain outside the block. Test both policies in isolated namespaces with `bash scripts/guard-test.sh`, `CLOSED=1 bash scripts/guard-test.sh` and `bash scripts/netns.sh`.

### Optional USB statistics archive

Available from r63. Enable traffic statistics first. Mount a dedicated Linux filesystem
(ext2/3/4, Btrfs or F2FS from a /dev device) at `/mnt/veyra-stats`.
The mounted root must belong to root and have mode 0700. Use a trusted volume.
Set `veyra.main.usage_usb=1` in UCI and commit it. The next Veyra start
picks it up. Restarting Veyra interrupts active proxy sessions.

With the option off (default) or no suitable mount, sampling continues in RAM.
At most once per 15 minutes per file, the service saves hourly counters in
`veyra-nodes.json` (168 hours, 16,384 node-hour entries) and
`veyra-clients.json` (168 hours, 256 devices per hour). Each file is limited
to 2 MiB. These plaintext snapshots include node identifiers and device MACs.
No live flow hashes, proxy keys or URLs are archived. Disabling collection does
not erase existing USB files. Remove both files separately to clear them.

On first available snapshot after boot, RAM wins for overlapping hours.
Mount before collection starts to avoid losing the partial hour. Missing,
unreadable or invalid archives are skipped. Writes are best effort and may
replace invalid files. Unplugging or losing power can lose recent samples.

### Local encrypted DNS upstream (r64)

Optional, off by default. Install a compatible AdGuardTeam dnsproxy binary
(tested with v0.75.0) on the router PATH and bind-dig for inspector checks.
Choose Cloudflare or Google with DoH or DoT under DNS → Local DNS.
Save and restart Veyra. The supervised process listens on 127.0.0.1:10553
over TCP and UDP, with a 1 MiB cache. Initial provider hostname resolution
uses ordinary DNS to 1.1.1.1 or 8.8.8.8 respectively. Queries then use the
chosen encrypted transport. There is no plaintext retry for client queries.

First check Veyra in the inspector or run
`dig @127.0.0.1 -p 10553 example.org A`. A failed local check is expected
when the service is off. Confirm a working A answer before changing any
forwarder. For an isolated Linux test with dnsproxy, dnsmasq and dig, run
`sh scripts/resolver-smoke.sh google-doh` from the repository root.

To use this for LAN clients, add 127.0.0.1#10553 as upstream in dnsmasq,
or 127.0.0.1:10553 in AdGuard Home if it already handles LAN DNS.
Veyra does not edit either service. Retain the previous settings for recovery.
Other upstreams may receive queries while enabled. If Veyra is the only
upstream, stopping it interrupts DNS. Restore the previous upstream before
disabling Veyra. The port 53 redirect setting remains independent.

### Group DNS and AdGuard Home

With local DNS enabled, assign an encrypted resolver in Groups. Restart Veyra
after editing groups or refreshing their lists to rebuild the private dnsproxy
upstream file. The default profile supplies bootstrap DNS. Explicit group
overrides match literal domain suffixes network-wide, independently of server
pinning. The first override wins for identical suffixes. IP, GeoSite, disabled,
device and interface lists are skipped. The generated file is limited to 4 MiB.
Use `PATH="$PWD/backend/target/debug:$PATH" sh scripts/resolver-smoke.sh google-dot group`
after a debug build to test an override with a separate dnsmasq.

The inspector can query an AdGuard Home UDP listener on IPv4 loopback port 53
when dnsmasq lists that exact address as an upstream. No AdGuard credentials
or configuration writes are required. Pointing AdGuard at the local resolver
remains manual. An unavailable listener does not prove a DNS outage.
