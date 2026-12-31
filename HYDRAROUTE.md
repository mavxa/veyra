# Veyra and HydraRoute

Reviewed 2026-12-31 against [Neo and HRweb](https://github.com/Ground-Zerro/HydraRoute/tree/e0fa846fedef9581d844ebbe633181afbdd682e7/Neo) and the [OpenWrt package tree](https://github.com/Ground-Zerro/hydraroute-openwrt/tree/f1489e67ed3c8de5bd39763470c79c97a3600ab1/package). HydraRoute lists Neo as current, Classic and Relic as retired. No separate Neo2 tree or repository was identified in Ground-Zerro’s public GitHub repositories. This comparison covers the published features of those snapshots.

| Capability | Veyra r72 | Evidence or remaining work |
| --- | --- | --- |
| Selective routing | Domain suffixes, exact detections, IPv4/IPv6 CIDR, direct, block, device policies, interface binding, order and overlap audit | engine.rs, inspect.rs, scripts/netns.sh. Keenetic policy objects have no native OpenWrt equivalent |
| DNS response learning | Partial | Resolver checks, TTL, CNAME, shared IP inspection and optional LAN redirect. No passive DNS learning for all LAN and VPN clients |
| HTTP, TLS and QUIC names | Xray sniffing on intercepted traffic | Tested shared IP with HTTP Host, TLS and HTTP/3. No separate NFLOG path or verified fragmented multi-datagram coverage |
| Firewall recovery | Guard restores nftables and routes | Guard and namespace tests plus live fw4 syntax check. Live destructive reload and targeted conntrack deletion pending |
| Third-party rule consumers | Local JSON match, dump and decisions commands | Active LAN projection. No hrneo socket protocol or expansion of GeoSite databases |
| Lists | Manual uploads, HTTPS scheduling, GeoIP/GeoSite databases, seven [Geo-Aggregator](https://github.com/Ground-Zerro/Geo-Aggregator) presets | No dynamic full service index, CSV or Keenetic FQDN object import/export |
| Subscriptions and servers | Multiple providers, manual keys, filters, preview, QR, header overrides and per-feed scheduling, two-hop routes and per-server transports | scripts/subscriptions.py and frontend/test.mjs. See README for protocol restrictions and service interruption on pool changes |
| Balancing and fallback | leastPing, leastLoad, random and roundRobin, primary and reserve, fail-open or block | Run scripts/failover.py with TEST_STRATEGY. Logs can show named per-flow decisions when tracing is enabled |
| Diagnostics and statistics | Saved and active rules, detected routes, selection events, service checks, hourly traffic and bounded history | Physical WAN egress pending. Per-client hourly, daily and weekly counters use sampled IPv4 flows |
| DNS service | Optional dnsproxy DoH/DoT, group upstreams, dnsmasq and AdGuard Home checks | Manual forwarder wiring. No bundled hrdns, ECS control or advertising filter manager |
| Router management | LuCI with rpcd, service controls, UCI, backup and rollback | No web shell, file browser, bundled kernel modules or VPN server installer |

The OpenWrt distribution also ships tunvless, AmneziaWG, aroute and Phobos components. Veyra uses Xray and existing interfaces or local proxy endpoints. [Phobos](https://github.com/Ground-Zerro/Phobos), [AtlasTunnel](https://github.com/Ground-Zerro/AtlasTunnel) and [HecateEye](https://github.com/Ground-Zerro/HecateEye) have independent deployment lifecycles. Direct phobos link import and remote deployment were not tested. [DomainMapper](https://github.com/Ground-Zerro/DomainMapper) and [DNS-RouteSync-Navigator](https://github.com/Ground-Zerro/DNS-RouteSync-Navigator) cover address aggregation and router DNS synchronization outside the current Veyra inspector.
