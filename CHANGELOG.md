# Veyra release notes

## 0.1.0_alpha1-r79 · 2026-12-31

Alpha preview for OpenWrt 25.12.2. Download `veyra-preview` from [Actions run 52989116243](https://github.com/mavxa/veyra/actions/runs/52989116243) for [commit 0c2c9b6](https://github.com/mavxa/veyra/commit/0c2c9b6daed997af7e4c7bcf3979f60bd1f22e1f). Follow the [installation guide](README.md#preview-packages) with one core APK for your architecture and the matching LuCI APK.

### Changes since r76

- The connection inspector can confirm the outgoing interface for direct TCP connections and supported TCP tunnels. Ambiguous matches stay unconfirmed. Reset is limited to a single owned TCP socket after rechecking its cookie and inode. Tunnel resets are disabled.
- Scheduled pool changes are opt-in. Veyra checks new servers and the fallback before switching. Existing TCP and UDP flows can finish on the old handlers while Xray remains running.
- If the catalog is locked, the guard retries rollback. After an Xray crash, automatic recovery uses the last confirmed pool in RAM. The crash interrupts existing connections. An explicit start or router reboot loads the saved catalog.

### Before upgrading

Back up the catalog, UCI settings and local overrides. Check [downgrade compatibility](README.md#arm64-rollback-checks) before changing versions. Scheduled pool changes require a restart to enable the local Xray HandlerService. Leave this option off on routers with untrusted local users.

### Verification

- The r79 build passed on the second CI attempt. The first attempt timed out during the XHTTP stream-up test with REALITY. Twelve consecutive local runs on the same commit passed. The timeout remains unexplained.
- Isolated LAN tests covered nine pool failure scenarios. OpenWrt x86_64 in QEMU passed the r25 → r79 → r25 package cycle, firewall reload and Xray recovery.
- The physical Cudy firewall reload used core r75 and LuCI r76. Browser checks used the installed LuCI assets and read-only RPC responses from that router. The device stayed on those versions.

### SHA-256

The APKs are unsigned. Verify the download source and compare both files with these hashes and the artifact's `SHA256SUMS`.

```text
5f9209b2b40d9532344fb77f6c8e833769bac5045b3dcca25fb620eec1d69c8c  luci-app-veyra-0.1.0_alpha1-r79.noarch.apk
c0d2a2eb4382ba4af9c6bf3ebc42e23fb580687cf82f286a43097e18f452855f  veyra-0.1.0_alpha1-r79.aarch64_cortex-a53.apk
4d467255d1bef33148b8e6806a47224c923963ed8c8b16858e677501db4996ba  veyra-0.1.0_alpha1-r79.x86_64.apk
```
