import { expect, test } from "bun:test";
import { audit } from "./src/audit";

test("specific exceptions, suffix boundaries, and effective precedence", () => {
  const { findings } = audit(
    {
      block: ["ads.example.org"],
      direct: [".EXAMPLE.ORG"],
      proxy: ["notexample.org", "cdn.example.org", "x.ads.example.org"],
    },
    false,
  );
  expect(findings.map((f) => [f.first.value, f.second.value])).toEqual([
    ["ads.example.org", ".EXAMPLE.ORG"],
    ["ads.example.org", "x.ads.example.org"],
    [".EXAMPLE.ORG", "cdn.example.org"],
  ]);
});
test("canonical IPv4, IPv6, host bits, disabled lists, pinned overrides", () => {
  const rules = {
    groups: [
      { name: "A", strategy: "leastPing", members: ["x"], lists: ["media"] },
    ],
    lists: [
      {
        name: "media",
        networks: ["192.0.2.21/24", "2001:db8::/32", "::1"],
        proxy: [],
      },
      { name: "off", disabled: true, networks: ["192.0.2.0/25"], proxy: [] },
    ],
    networks: [
      "192.0.2.255",
      "192.0.3.0",
      "2001:0db8:1::1",
      "2001:db9::1",
      "0:0:0:0:0:0:0:1/128",
    ],
  };
  expect(audit(rules, false).findings.map((f) => f.kind)).toEqual([
    "overlap",
    "overlap",
    "overlap",
  ]);
  expect(audit(rules, true).findings.map((f) => f.kind)).toEqual([
    "duplicate",
    "duplicate",
    "duplicate",
  ]);
});
test("device contradictions and malformed entries", () => {
  const result = audit(
    {
      bypass_devices: ["192.168.1.1"],
      proxy_devices: ["192.168.1.1", "8.8.8.8"],
      networks: ["::/0", "1234::zz", "192.0.2.257", "192.0.2.0/33"],
      direct: ["-invalid", "192.0.2.1"],
    },
    false,
  );
  expect(result.findings[0].kind).toBe("device");
  expect(result.invalid).toHaveLength(7);
});

test("group order changes the winner and device conflicts appear first", () => {
  const groups = ["video", "news"].map((name) => ({
    name,
    strategy: "leastPing",
    members: ["x"],
    lists: [name],
  }));
  const lists = groups.map(({ name }) => ({
    name,
    networks: [],
    proxy: ["example.org"],
  }));
  const rules = {
    groups,
    lists,
    bypass_devices: ["10.0.0.1"],
    proxy_devices: ["10.0.0.1"],
  };
  const { findings } = audit(rules, false);
  expect(findings.map((f) => f.kind)).toEqual(["device", "overlap"]);
  expect(findings[1].first.file).toBe("video");
  expect(
    audit({ ...rules, groups: [...groups].reverse() }, false).findings[1].first
      .file,
  ).toBe("news");
});
test("interface priority follows list order even with a pin", () => {
  const lists = ["wg1", "wg0", "wg1"].map((device, i) => ({
    name: String(i),
    interface: device,
    networks: [],
    proxy: ["work.example"],
  }));
  const r = audit({ lists, proxy: ["work.example"] }, true);
  expect(r.findings.map((f) => f.kind)).toEqual([
    "overlap",
    "overlap",
    "duplicate",
  ]);
  expect(r.findings.every((f) => f.first.file === "0")).toBe(true);
});
test("device ranges cover private and ULA prefixes only", () => {
  const result = audit(
    {
      bypass_devices: ["192.168.3.0/24", "fd10::/64"],
      proxy_devices: ["fd10::5", "192.168.3.9", "10.0.0.1/7", "fc00::/6"],
    },
    false,
  );
  expect(result.findings.filter((f) => f.kind === "device")).toHaveLength(2);
  expect(result.invalid).toEqual(["10.0.0.1/7", "fc00::/6"]);
});
test("database categories are exact keys, not domain prefixes", () => {
  const r = audit(
    {
      proxy: ["geosite:youtube", "geosite:youtube-other"],
      networks: ["geoip:de", "geoip:../../file"],
      direct: ["geosite:youtube"],
    },
    false,
  );
  expect(r.invalid).toEqual(["geoip:../../file"]);
  expect(r.findings.length).toBe(1);
});
