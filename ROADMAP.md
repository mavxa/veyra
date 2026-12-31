# Veyra roadmap

Milestones describe planned work. Check tasks only after tests pass. Keep old catalogs readable and unmatched LAN traffic direct. Test policy changes in isolation before deploying to a live router.

## v0.2.0 — Server groups and routing
- [x] Apply compatible route changes and pin or release loaded servers without restarting Xray.
- [x] Create named server groups, assign domain and CIDR lists, and show rule precedence.
- [x] Choose least ping, random or round robin per group.
- [x] Add Xray leastLoad over two healthy candidates ranked by observed delay.
- [x] Configure named reserve groups with automatic failover and recovery.
- [x] Configure named group fail-open or block, Xray check interval, stable pool sweep pause, request timeout and hold time.
- [x] Compare saved and running Xray rules for domains, IPs and source devices.
- [x] Inspect current leastPing and leastLoad group candidates and reserve decisions on demand.
- [ ] Inspect actual egress interface and per-connection server. Xray decision history identifies the selected node and the debug observer confirms direct or interface-bound TCP SYN interfaces. Physical proxy-tunnel egress remains unconfirmed.
- [x] Show later matching rules shadowed by a higher-priority rule for an inspected target.
- [x] Audit enabled lists and manual entries for overlaps, duplicates and device contradictions before saving.
- [x] Reorder groups in both directions while keeping server searches attached.
- [x] Support interface destinations and explicit ordering among interface lists.

## v0.3.0 — List management
- [x] Fetch HTTPS lists on a schedule, validate changes and retain last good data.
- [x] Support optional OpenWrt GeoIP and GeoSite databases with curated presets.
- [x] Automate geodata updates with storage checks and rollback.
- [x] Enable, edit and search individual lists.
- [x] Identify overlaps and preview diffs.

## v0.4.0 — Devices
- [x] Discover DHCP clients with name, MAC, IP and activity.
- [x] Assign rules, groups or interfaces to devices and subnets, including IPv6.
- [x] Show device traffic and test precedence against service policies.

## v0.5.0 — DNS
- [x] Configure an optional local DoH or DoT upstream with bootstrap, cache and inspector health checks. LAN forwarder selection remains manual. DoH passed through dnsmasq. Successful DoT on a network allowing TCP 853 still needs verification.
- [x] Assign DNS to group domain lists and check the local AdGuard Home forwarder in the inspector. Upstream wiring is manual.
- [x] Verify HTTP Host, TLS and QUIC SNI selection for two domains sharing a WAN IP in netns.
- [x] Match DNS answers to routes with TTL expiry and shared-address handling in the on-demand IPv4 inspector (bind-dig).
- [x] Show the matching CNAME chain in the inspector. Bound traversal, reject cycles, honor explicit direct and block rules, and avoid routing an entire shared CDN address for one alias.
- [x] Inspect dnsmasq counters, LAN DNS and AdGuard Home process status on demand.
- [x] Offer opt-in redacted query history for manual DNS checks in the inspector.

## v0.6.0 — Recovery and monitoring
- [x] Test alternatives, switch to reserve groups, recover and log each decision. Opt-in named decision history supplements periodic samples. All four strategies passed real Xray failure, reserve, block and recovery fixtures. History is bounded and ephemeral.
- [x] Supervise LuCI LAN restarts and restore the previous Xray runtime on startup failure.
- [x] Restore unchanged LuCI UCI snapshots after failed guarded restarts and offer explicit LAN fail-open or fail-closed behavior while interception rules are installed.
- [x] Quarantine unstable nodes temporarily and periodically retest them.
- [x] Add balanced, gaming, streaming, stability, favorites and custom ranking profiles.
- [ ] Support selective connection resets and verify fw4 on hardware. The debug observer now resets one owned TCP socket after cookie and inode revalidation. Isolated netns tests cover two simultaneous flows, stale reset tokens, nft table loss and LAN device recreation. Hardware fw4 verification remains open.

## v0.7.0 — Connections and subscriptions
- [x] Add multiple subscriptions in one form with independent headers, duplicate detection, partial retries and individual removal.
- [x] Add external SOCKS5 and HTTP proxies, extend Shadowsocks, Hysteria2, XHTTP and chain support.
- [x] Evaluate PhobosWG, PhobosS5 and OpenWrt tunnel adapters. See README for device and local proxy boundaries.
- [x] Expose advanced transport options, mux, TLS fingerprints, fragmentation and noise controls where supported.
- [x] Add per-feed User-Agent and HWID, QR import, backups and preview of additions, changes and removals.
- [x] Preserve favorites across credential rotation and recover missing stars from the previous snapshot.
- [x] Opt in to guarded live application of validated scheduled HTTPS lists.
- [ ] Auto-apply verified subscription pool changes without interrupting existing flows. Membership preview, on-demand and opt-in background probes are available. Staged TCP replacement and rollback across two live streams tested on loopback. Live draining remains open.
- [x] Restore previous live routing on failed guard checks after a hot switch.

## v0.8.0 — Observability
- [x] Show the latest router sample, inspect recent probe times, and check enabled favorites when pinned.
- [x] Chart hourly traffic, show per-source and per-server shares and log temporary Auto Detect route changes.
- [x] Promote detected hosts to routing drafts and inspect current routes from historical events.
- [x] Compare public HTTPS responses directly and via Xray on demand, and retain categorized probe errors.
- [x] Investigate persistent XHTTP stream-up timeouts independently of batch size. Remote TLS and REALITY fixtures passed. Provider failures could not be reproduced on the two enabled profiles. See README.
- [x] Check individual services through each candidate and distinguish reachability from authentication.
- [x] Add server selection history with reasons, failure events and switch counts.
- [x] Show hourly, daily and weekly proxy traffic by server and source, CPU and RAM.
- [x] Keep historical device counters beyond active connections. Sampled DHCP IPv4 TCP and UDP totals by MAC for up to 168 hourly buckets in RAM.
- [x] Bound RAM usage and offer optional USB persistence for hourly node and device counters.

## v0.9.0 — LuCI redesign and testing
- [x] Organize Overview, Servers, Subscriptions, Groups, Routing, Lists, Devices, DNS, Statistics, Diagnostics, Logs and Settings.
- [x] Check Bootstrap and mavxa palette inheritance in Chromium, Russian and English, 320–1440px widths and keyboard tab activation.
- [ ] Verify layout and navigation on physical iOS Safari. Chromium keyboard navigation and accessibility tree checks pass on all twelve sections in Russian and English. The project owner waived the VoiceOver speech check. Speech output has not been tested.
- [x] Profile catalog reads through 2000 nodes and reject oversized catalogs on ARM64.
- [x] Verify low-memory behavior and sustained use on real hardware. Cudy ARM64 CLI memory limits and 36 consecutive hourly traffic buckets. See README for scope.

- [x] Before stable, expose per-device list, history and detection limits in Settings with memory checks and safe handling of existing larger catalogs.

## v1.0.0 — Stable release
- [x] Verify package installation and downgrade, catalog backup and restore on OpenWrt x86_64, plus IPv4/IPv6 selective routing in netns.
- [ ] Verify remaining ARM64 rollback paths including interrupted installation and reboot. Mixed-version rollback after a simulated core-only installation, package cycle and incompatible catalog checks passed on Cudy. r71 ↔ r72 also rejects downgrading a catalog with a mandatory hop. Physical reboot and interrupted APK writes are unverified.
- [x] Publish supported targets, install guides, limitations, checksums and release notes.

## 2026-12-31. r77 working tree

Кодовая проверка r77 прошла. `cargo fmt`, Clippy `-D warnings`, Rust tests, netns egress/reset fixture, Bun/Vite and Chromium 320–1440 passed on mv-1. The frontend test was run with the pinned local Chromium shell and the Xray path used by CI. Рабочий Cudy не изменялся.
Release gate r77 остаётся открытым. Physical iPhone Safari, fw4 on hardware, ARM64 reboot and interrupted APK write remain unverified. Stable is blocked by these hardware gates and the still-open live-draining requirement for automatic pool changes.
