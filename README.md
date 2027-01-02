<p align="center">
  <img src="public/banner-veyra.png" width="640" alt="Veyra">
</p>

<p align="center"><b>English</b> · <a href="README.ru.md">Русский</a></p>

<p align="center">
  <strong>Selective routing for OpenWrt, managed in LuCI</strong><br>
  Send a site, a device or a subnet through Xray. Keep everything else on your usual route.
</p>

<p align="center">
  <a href="docs/reference.md"><img alt="Docs · LuCI" src="https://img.shields.io/badge/Docs-LuCI-087ab5?style=for-the-badge&amp;logo=gitbook"></a>
  <a href="#installation"><img alt="OpenWrt · APK + IPK" src="https://img.shields.io/badge/OpenWrt-APK%20%2B%20IPK-0076a8?style=for-the-badge&amp;logo=openwrt"></a>
  <a href="https://github.com/mavxa/veyra/releases/tag/v1.0.0"><img alt="Release · v1.0.0" src="https://img.shields.io/badge/Release-v1.0.0-598014?style=for-the-badge"></a><br>
  <a href="https://github.com/mavxa/veyra/actions/workflows/build.yml"><img alt="CI · GitHub Actions" src="https://img.shields.io/github/actions/workflow/status/mavxa/veyra/build.yml?branch=main&amp;style=for-the-badge&amp;logo=github"></a>
  <a href="LICENSE"><img alt="License · MIT" src="https://img.shields.io/badge/License-MIT-535e74?style=for-the-badge"></a>
  <a href="https://github.com/mavxa/veyra/stargazers"><img alt="GitHub · Star" src="https://img.shields.io/badge/GitHub-Star-63622b?style=for-the-badge&amp;logo=github"></a>
</p>

<p align="center"><a href="#why-veyra">Why Veyra</a> · <a href="#installation">Installation</a> · <a href="#features">Features</a> · <a href="#screenshots">Screenshots</a></p>

## Why Veyra

Give the TV a streaming group with a backup server, send work traffic through an existing VPN interface and keep games on the direct connection. Set it up once in LuCI for the whole network.

- **Choose when to switch.** Pin a favorite or let Veyra weigh latency, jitter and failures. A healthy server keeps its place until a challenger wins repeated checks.
- **See why a site took a route.** Preview the winning rule for a hostname and client IP. Compare it with the running rules and inspect the decision Xray actually made.
- **Manage several subscriptions together.** Combine feeds and manual links, then filter by country or name. With [scheduled pool updates](docs/reference.md#guarded-live-updates) enabled, Veyra checks new servers before switching. Compatible updates let existing connections finish on the old servers. A full restart interrupts them.

**Engine support** · Veyra 1.0.0 and the OpenWrt service use **Xray-core**. The development CLI can manage a separate **sing-box** catalog. Set `VEYRA_DIR` to a private test directory outside `/etc/veyra`. Use `veyra sing-box-add` with the same JSON as `veyra add`, then `veyra sing-box-check`.

Run `veyra sing-box-list` to see `singBoxError` on each profile, including disabled and unselected entries. A null value means Veyra can translate the profile. Use `veyra sing-box-check` to validate the selected configuration against the installed binary.

With several eligible servers, URLTest probes `https://www.gstatic.com/generate_204` through each proxy every three minutes while active. Set `VEYRA_HEALTH_MINUTES` to 1, 3, 5 or 10 to change the interval. Use favorite mode `all` or `only`. To pin a server, pass `{"id":"…"}` to `veyra sing-box-select`. Pass `{"id":"auto"}` to resume URLTest. If all proxies fail, only explicit direct rules allow direct traffic.

Run `veyra sing-box-run` for foreground SOCKS and HTTP on `127.0.0.1:11808`. Set domain rules with `veyra sing-box-routes` and JSON such as `{"routes":{"block":["ads.example"],"direct":["example.org"]}}`. Blocks take priority over direct routes. Use `veyra sing-box-rollback` to restore the previous catalog.

| Preview checks | Coverage |
|---|---|
| sing-box 1.14.13 on Linux | Configs for HTTP, SOCKS5, Shadowsocks, Trojan, VMess, VLESS TLS/REALITY, Hysteria2 without obfuscation, WS, basic gRPC and HTTPUpgrade |
| Linux netns | Experimental TProxy for IPv4/IPv6, domain and IP lists, device rules, interface binding and leastPing groups via URLTest. Empty groups block traffic. Unmatched LAN traffic goes direct. |
| OpenWrt ARM64, 1.14.7-pdk-r31 | Catalog edits, rollback and HTTPS over SOCKS through an HTTP proxy. Requires mixed inbound. |
| Unsupported | Reserve groups, group DNS, group fail-open, geosite, geoip, XHTTP, chains, mux, fragmentation, REALITY spiderX and gRPC authority or multi mode. The OpenWrt service and LuCI still use Xray. |

### Coming from Podkop or HydraRoute?

**Podkop** · Keep the rules you already maintain. In **Routing → Import Podkop · main**, preview domains, subnets and compatible community lists from the main proxy section. Review the draft, then assign traffic to Veyra groups. This is a one-time import. Converting SRS lists requires the sing-box utility. Run only one LAN interceptor at a time.

**[HydraRoute for OpenWrt](https://github.com/Ground-Zerro/hydraroute-openwrt)** · If you already route traffic by interface, you can keep using those interfaces alongside Xray groups. In LuCI, give a group its own reserve and failure policy, inspect the selected route and [roll back a failed live change](docs/reference.md#guarded-live-updates).

![Veyra overview in the Vantage theme](public/theme-vantage.png)

## Installation

Download the `veyra` core for your architecture, `luci-app-veyra` and `SHA256SUMS` from [Veyra 1.0.0](https://github.com/mavxa/veyra/releases/tag/v1.0.0). Copy them to an empty directory on the router. You need LuCI, SSH and working package feeds.

| OpenWrt | Check architecture | Package pair |
|---|---|---|
| 25.12 / apk | `cat /etc/apk/arch` | Core APK and `noarch` LuCI APK |
| 24.10 / opkg | `opkg print-architecture` | Core IPK and `all` LuCI IPK |

Core builds cover `x86_64`, `aarch64_cortex-a53` and `mipsel_24kc`. For OpenWrt Snapshot, check both package format and architecture. Snapshot builds are untested.

> [!IMPORTANT]
> Use Xray 26.11.9 or newer. In QEMU on OpenWrt 24.10.5, stock Xray 25.1.30 failed configuration validation. The service started with 26.12.22. Check `xray version` before setup. In-app geodata downloads require apk.

Compare the `sha256sum` output with the release manifest before installing. The packages are unsigned. Run only the block for your package manager.

**APK**

```sh
sha256sum ./*.apk
apk update
apk add --simulate --allow-untrusted ./veyra-*.apk ./luci-app-veyra-*.apk
apk add --allow-untrusted ./veyra-*.apk ./luci-app-veyra-*.apk
/etc/init.d/rpcd reload
```

**IPK**

```sh
sha256sum ./*.ipk
opkg update
opkg install ./veyra_*.ipk ./luci-app-veyra_*.ipk
/etc/init.d/rpcd reload
```

**Upgrading?** First save private copies of `/etc/veyra`, `/etc/config/veyra`, local overrides and the previous package pair. The catalog and backups contain plaintext credentials. Check [downgrade compatibility](docs/reference.md#arm64-rollback-checks) before changing packages.

<details>
<summary>KeeneticOS + Entware · experimental builds for volunteer testing</summary>

**Untested on Keenetic hardware.** CLI and local SOCKS5 on `127.0.0.1:10808` only. No LuCI, autostart or LAN interception. The following sections cover OpenWrt.

Set up [Entware](https://support.keenetic.com/titan/kn-1811/en/20980-installing-the-entware-repository-on-a-usb-drive.html). Check `opkg print-architecture`. Download just one `veyra-entware` IPK matching `aarch64-3.10` or `mipsel-3.4`, verify SHA-256 and confirm a compatible Xray is available. The Entware feed may carry an older version.

Run `opkg install ./veyra-entware_*.ipk`. Pass JSON like `{"links":"<server link>"}` to `/opt/bin/veyra add` on stdin. Run `/opt/bin/veyra check`, then `/opt/bin/veyra run` in the foreground. Configuration and credentials live in `/opt/etc/veyra`.

</details>

## First connection

1. Open **LuCI → Services → Veyra** over a trusted connection. A fresh install leaves the service and LAN interception off.
2. In **Subscriptions**, add a trusted HTTPS feed or paste a server link. Preview the nodes, filter unwanted entries and save.
3. In **Servers**, test and pin one working server for the first run. Choose **Apply and restart**. Check **Overview** for the selected server and service status.
4. On the router, test an HTTPS request through local SOCKS with remote DNS.

```sh
curl -fsS --max-time 15 --proxy socks5h://127.0.0.1:10808 https://example.org/
```

A successful request returns HTML. Switch to **Auto-select** or enable **Start on boot** once the test passes. LAN devices still use their original routes.

## LAN routing

Keep a second SSH session open. Check that `nft`, `kmod-nft-tproxy` and `ip-full` are available. Reserve routing table and priority `22085` and mark `0x5645`. Disable competing transparent proxies and flow offloading. Keep ports 12345 and 12346 closed to WAN.

1. In **Routing**, add a domain such as `example.org` to the proxy list. Preview the rule with the client address. Reserve DHCP addresses for device policies.
2. In `/etc/config/veyra`, set the trusted LAN bridge and router address as shown below. Add a ULA for IPv6 interception if needed. Without it IPv6 stays direct. Optional DNS redirect sends TCP/UDP 53 to the router resolver.
3. Enable **Route LAN traffic through Xray** in Settings, save, run `/etc/init.d/veyra validate` and only then apply and restart. Wait for healthy probes, open the site from a LAN client and inspect the decision in **Diagnostics**. Check an unrelated direct site too. Enable hybrid mode to leave unrelated traffic outside Xray, subject to [port and rule limits](docs/reference.md#hybrid-interception).

Example for step 2. Create the file if missing or edit its existing `main` section. Replace both values for your network and reload the LuCI page.

```uci
config service 'main'
    option interface 'br-lan'
    option ipv4 '10.77.0.1'
    option lan_enabled '0'
```

> **Default failure policy** — Traffic can go direct after repeated health check failures. Optional blocking covers intercepted traffic while the nftables table exists. It cannot cover early boot or service stops. A full restart interrupts intercepted connections. To return to local SOCKS, disable LAN interception and restart.

## Features

| Area | What you can do |
| --- | --- |
| Servers | Import VLESS, Trojan, VMess AEAD, Shadowsocks AEAD, Hysteria2, HTTP CONNECT and SOCKS5. Customize transports, including XHTTP, and set up supported two-hop connections. |
| Subscriptions | Combine manual links and multiple feeds, preview changes, filter by name or country, schedule refreshes and test new nodes. QR import depends on browser support. |
| Selection | Pin a server or rank candidates by latency, jitter and failures. Prefer favorites, set a hold time and review switch history. |
| Groups | Choose leastPing, leastLoad, random or roundRobin. Add a reserve group and decide whether to block or go direct if all nodes fail. |
| Rules | Match domains, IP prefixes and source devices. Route to a group or interface, audit overlaps, import Podkop lists and update HTTPS lists. Experimental Auto Detect is off by default. |
| DNS | Use the router resolver or connect dnsproxy for DoH/DoT. Assign upstreams per group. Wire dnsmasq or AdGuard Home manually. |
| Monitoring | Inspect Xray decisions, check services and view sampled device and server traffic for up to seven days. The TCP inspector marks ambiguous interfaces as unconfirmed. |
| Recovery | Validate changes, restore a catalog snapshot and test scheduled pool changes before switching. Compatible updates let existing flows finish while Xray stays up. |

**Rule priority** runs from blocked domains to direct domains, devices, groups, interfaces and finally the default proxy lists. Hidden hostnames may require IP rules. VLESS and Trojan require TLS or REALITY. HTTP CONNECT and SOCKS5 do not encrypt the hop to the proxy.

[Transport limits](docs/reference.md#scope) · [Groups](docs/reference.md#server-groups) · [Live updates](docs/reference.md#guarded-live-updates) · [Outage policy](docs/reference.md#lan-outage-policy)

## Screenshots

**iPhone · LuCI r76** — Dark and light modes. Open any screenshot at full size.

<p align="center">
  <a href="public/mobile-dark.png"><img width="34%" src="public/mobile-dark.png" alt="Dark · iPhone"></a>
  <a href="public/mobile-light.png"><img width="34%" src="public/mobile-light.png" alt="Light · iPhone"></a>
</p>

| Servers | Subscriptions |
| :---: | :---: |
| [![Servers](public/servers.png)](public/servers.png) | [![Subscriptions](public/subscriptions.png)](public/subscriptions.png) |

<details>
<summary><b>Groups, routing, lists and devices</b></summary>

| Groups | Routing |
| :---: | :---: |
| [![Groups](public/groups.png)](public/groups.png) | [![Routing](public/routing.png)](public/routing.png) |

| Lists | Devices |
| :---: | :---: |
| [![Lists](public/lists.png)](public/lists.png) | [![Devices](public/devices.png)](public/devices.png) |

</details>

<details>
<summary><b>DNS, settings, statistics and diagnostics</b></summary>

| DNS | Settings |
| :---: | :---: |
| [![DNS](public/dns.png)](public/dns.png) | [![Settings](public/settings.png)](public/settings.png) |

| Statistics | Diagnostics |
| :---: | :---: |
| [![Statistics](public/statistics.png)](public/statistics.png) | [![Diagnostics](public/diagnostics.png)](public/diagnostics.png) |

</details>

<details>
<summary><b>Logs</b></summary>

![Logs](public/logs.png)

</details>

<details>
<summary><b>LuCI themes and holiday variants</b></summary>

| Vantage | Vantage · Holiday |
| :---: | :---: |
| [![Vantage](public/theme-vantage.png)](public/theme-vantage.png) | [![Vantage · Holiday](public/theme-vantage-christmas.png)](public/theme-vantage-christmas.png) |

| Bootstrap | Bootstrap · Holiday |
| :---: | :---: |
| [![Bootstrap](public/theme-bootstrap.png)](public/theme-bootstrap.png) | [![Bootstrap · Holiday](public/theme-bootstrap-christmas.png)](public/theme-bootstrap-christmas.png) |

| Glass | Glass · Holiday |
| :---: | :---: |
| [![Glass](public/theme-glass.png)](public/theme-glass.png) | [![Glass · Holiday](public/theme-glass-christmas.png)](public/theme-glass-christmas.png) |

</details>

## Troubleshooting

- **Missing LuCI menu** — Confirm both packages are installed, reload rpcd and sign in again.
- **SOCKS fails** — Run `veyra check` and `/etc/init.d/veyra status`. Check the router clock, certificates and server settings. Pin one working node before testing a large pool.
- **A site goes direct** — Check LAN health, the IP family and rule priority. Enable decision tracing temporarily and compare the saved rule with the running configuration. Logs can reveal browsing activity.
- **Unexpected behavior after an update** — Restoring a catalog changes saved data. Validate it and apply it separately to change the running process.

[CLI and development](docs/reference.md#local-development) · [Reference](docs/reference.md) · [Report an issue](https://github.com/mavxa/veyra/issues) · [MIT](LICENSE)

When reporting a problem, include OpenWrt, Veyra and Xray versions. Remove subscription URLs, keys, IPs and identifying logs.
