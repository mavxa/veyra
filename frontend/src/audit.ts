import type { Rules } from "./Routes";

type Entry = {
  key: string;
  value: string;
  rank: number;
  file?: string;
};
type Finding = {
  kind: "overlap" | "duplicate" | "device";
  first: Entry;
  second: Entry;
};

export function normalizeDomain(value: string) {
  return value
    .toLowerCase()
    .replace(/^(?:\*)?\./, "")
    .replace(/\.$/, "");
}

// A trailing separator keeps example.org distinct from notexample.org.
function domain(value: string) {
  const name = normalizeDomain(value);
  if (/^geosite:[a-z0-9-]{1,64}$/.test(name)) return name + ".";
  if (
    (/^\d+(\.\d+){3}$/.test(name) && network(name)) ||
    name.length < 2 ||
    name.length > 253 ||
    name
      .split(".")
      .some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
    return;
  return "d:" + name.split(".").reverse().join(".") + ".";
}

function network(value: string) {
  if (/^geoip:[a-zA-Z0-9-]{1,64}$/.test(value))
    return value.toLowerCase() + ".";
  const [addr, prefix, ...rest] = value.split("/");
  const v6 = addr.includes(":");
  const width = v6 ? 128 : 32;
  const bits = prefix === undefined ? width : Number(prefix);
  if (
    rest.length ||
    (prefix !== undefined && !/^\d+$/.test(prefix)) ||
    bits < 1 ||
    bits > width
  )
    return;
  let binary: string;
  if (v6) {
    if (!/^[\da-f:.]+$/i.test(addr)) return;
    let host: string;
    try {
      host = new URL("http://[" + addr + "]").hostname.slice(1, -1);
    } catch {
      return;
    }
    const [left, right] = host.split("::");
    const words = (s: string) =>
      s
        ? s
            .split(":")
            .map((w) => parseInt(w, 16).toString(2).padStart(16, "0"))
            .join("")
        : "";
    const tail = words(right ?? "");
    binary = words(left).padEnd(128 - tail.length, "0") + tail;
  } else {
    const bytes = addr.split(".");
    if (
      bytes.length !== 4 ||
      bytes.some((b) => !/^(0|[1-9]\d{0,2})$/.test(b) || Number(b) > 255)
    )
      return;
    binary = bytes.map((b) => Number(b).toString(2).padStart(8, "0")).join("");
  }
  return (v6 ? "6:" : "4:") + binary.slice(0, bits);
}

export function audit(rules: Rules, pinned: boolean) {
  const groups = pinned ? [] : (rules.groups ?? []);
  const interfaces = (rules.lists ?? []).filter(
    (l) => !l.disabled && l.interface,
  );
  const base = groups.length + 2;
  const fallback = base + interfaces.length;
  const entries: Entry[] = [];
  const invalid: string[] = [];
  const findings: Finding[] = [];
  function add(
    values: string[] = [],
    rank: number,
    encode: (v: string) => string | undefined,
    file?: string,
  ) {
    for (const value of values) {
      const key = encode(value);
      if (key) entries.push({ value, key, rank, file });
      else invalid.push(value);
    }
  }
  add(rules.block, 0, domain);
  add(rules.direct, 1, domain);
  add(rules.proxy, fallback, domain);
  add(rules.networks, fallback, network);
  for (const list of rules.lists ?? []) {
    if (list.disabled) continue;
    const i = groups.findIndex((g) => g.lists.includes(list.name));
    const rank = list.interface
      ? base + interfaces.indexOf(list)
      : i < 0
        ? fallback
        : i + 2;
    add(list.proxy, rank, domain, list.name);
    add(list.networks, rank, network, list.name);
  }
  // Sorting puts each prefix before all its descendants. Keep only the
  // effective winner for each prefix, including for repeated identical keys.
  entries.sort((a, b) =>
    a.key === b.key ? a.rank - b.rank : a.key < b.key ? -1 : 1,
  );
  const stack: Entry[] = [];
  for (const entry of entries) {
    while (stack.length && !entry.key.startsWith(stack[stack.length - 1].key))
      stack.pop();
    const parent = stack.at(-1);
    if (parent) {
      const [first, second] =
        parent.rank <= entry.rank ? [parent, entry] : [entry, parent];
      findings.push({
        kind:
          first.rank === second.rank ||
          (first.rank >= base &&
            second.rank < fallback &&
            interfaces[first.rank - base].interface ===
              interfaces[second.rank - base].interface)
            ? "duplicate"
            : "overlap",
        first,
        second,
      });
      if (first === parent) continue;
    }
    stack.push(entry);
  }
  function device(value: string) {
    const key = network(value);
    if (
      !key ||
      !["4:00001010", "4:101011000001", "4:1100000010101000", "6:1111110"].some(
        (prefix) => key.startsWith(prefix),
      )
    ) {
      invalid.push(value);
      return;
    }
    return key;
  }
  for (const list of rules.lists ?? [])
    for (const ip of list.sources ?? []) device(ip);
  const devices: Entry[] = [];
  for (const [items, rank] of [
    [rules.bypass_devices, 1],
    [rules.proxy_devices, fallback],
  ] as const) {
    for (const value of items ?? []) {
      const key = device(value);
      if (key) devices.push({ value, key, rank });
    }
  }
  devices.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  let parent: Entry | undefined;
  for (const entry of devices) {
    if (parent && entry.key.startsWith(parent.key))
      findings.push({ kind: "device", first: parent, second: entry });
    else parent = entry;
  }
  const order = { device: 0, overlap: 1, duplicate: 2 };
  findings.sort((a, b) => order[a.kind] - order[b.kind]);
  return { findings, invalid, interfaces: interfaces.map((l) => l.interface!) };
}
