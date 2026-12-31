import { Geodata } from "./Geodata";
import { normalizeDomain } from "./audit";
import { Groups, type Group, type Member } from "./Groups";
import { RouteAudit } from "./RouteAudit";
import { useEffect, useMemo, useState } from "react";
import { t } from "./lang";
const fields = {
  proxy: t("Через прокси · домены и поддомены", "Proxy domains and subdomains"),
  networks: t(
    "Через прокси · IP и подсети CIDR",
    "Proxy IP addresses and CIDRs",
  ),
  direct: t("Напрямую · домены", "Direct domains"),
  block: t("Блокировать · домены", "Blocked domains"),
  bypass_devices: t(
    "Всегда напрямую · IPv4 или IPv6 ULA, CIDR",
    "Always direct · device IPv4 or IPv6 ULA, CIDR",
  ),
  proxy_devices: t(
    "Весь трафик через прокси · IPv4 или IPv6 ULA, CIDR",
    "Always proxy · device IPv4 or IPv6 ULA, CIDR",
  ),
};
type Field = keyof typeof fields;
const keys = Object.keys(fields) as Field[];
const parse = (s: string) => s.split(/[,\s]+/).filter(Boolean);
const isGeoIP = (item: string) => /^geoip:/i.test(item);
type List = {
  sources?: string[];
  disabled?: boolean;
  interface?: string;
  name: string;
  proxy: string[];
  networks: string[];
};
export type Rules = Partial<Record<Field, string[]>> & {
  lists?: List[];
  groups?: Group[];
  group_fail_open?: boolean;
};
declare global {
  interface Window {
    veyra_importlists?: () => Promise<Rules & { error?: string }>;
    veyra_exitinfo?: () => Promise<{ ip?: string; loc?: string }>;
  }
}
function routeLines(rules: Rules, servers: Member[]) {
  const lines = new Set<string>();
  const entries = (label: string, values: string[] = [], domains = false) => {
    for (const value of values) {
      const item = domains ? normalizeDomain(value) : value;
      lines.add(label + " · " + item);
    }
  };
  for (const k of keys)
    entries(fields[k], rules[k], ["proxy", "direct", "block"].includes(k));

  let priority = 0;
  for (const file of rules.lists ?? []) {
    const label = t("Список", "List") + " · " + file.name;
    lines.add(
      label + " · " + (file.disabled ? t("выкл.", "off") : t("вкл.", "on")),
    );
    if (file.interface)
      lines.add(label + " · #" + ++priority + " " + file.interface);
    entries(label + t(" · Источник", " · Source"), file.sources);
    entries(label, file.proxy, true);
    entries(label, file.networks);
  }
  const names = new Map(servers.map((s) => [s.id, s.name]));
  rules.groups?.forEach((group, i) => {
    const label = t("Группа", "Group") + " · " + group.name;
    lines.add(label + " · #" + (i + 1) + " " + group.strategy);
    if (group.resolver) lines.add(label + " · DNS " + group.resolver);
    if (group.reserve)
      lines.add(label + " · " + t("Резерв", "Reserve") + " " + group.reserve);
    entries(label + t(" · Список", " · List"), group.lists);
    entries(
      label + t(" · Сервер", " · Server"),
      group.members.map(
        (id) => (names.get(id) ?? "?") + " (" + id.slice(0, 8) + ")",
      ),
    );
  });
  if (rules.group_fail_open)
    lines.add(t("Прямой выход при отказе групп", "Direct fallback for groups"));
  return lines;
}

function RouteChanges({
  saved,
  draft,
  servers,
}: {
  saved: Rules;
  draft: Rules;
  servers: Member[];
}) {
  const [preview, show] = useState<{
    draft: Rules;
    added: string[];
    removed: string[];
  }>();
  function compare() {
    const before = routeLines(saved, servers);
    const after = routeLines(draft, servers);
    show({
      draft,
      added: [...after].filter((line) => !before.has(line)),
      removed: [...before].filter((line) => !after.has(line)),
    });
  }
  return (
    <section className="groups routeFile">
      <button type="button" onClick={compare}>
        {t("Сравнить с сохранёнными", "Compare with saved rules")}
      </button>
      {preview?.draft === draft && (
        <>
          <strong aria-live="polite">
            {t("Добавлено", "Added")} +{preview.added.length} ·{" "}
            {t("Удалено", "Removed")} −{preview.removed.length}
          </strong>
          {(preview.added.length > 0 || preview.removed.length > 0) && (
            <pre tabIndex={0}>
              {[
                ...preview.removed.map((line) => "− " + line),
                ...preview.added.map((line) => "+ " + line),
              ].join("\n")}
            </pre>
          )}
        </>
      )}
    </section>
  );
}

export function Routes({
  section, showGroups,
  routes,
  servers,
  pinned,
  running,
  secure,
  remote,
  detected,
  refreshDetected,
  forgetDetected,
  fetchList,
  save,
}: {
  section: "groups" | "lists" | "devices" | "routing";
  showGroups: () => void;
  routes: Rules;
  servers: Member[];
  pinned: boolean;
  running: boolean;
  secure: boolean;
  detected?: string[];
  refreshDetected: () => void;
  forgetDetected: (host: string) => void;
  remote: { name: string; hours: number; updated: number }[];
  fetchList: (args: object) => void;
  save: (r: Rules, live: boolean) => void;
}) {
  const [category, chooseCategory] = useState("");
  const [pending, set] = useState(false),
    [message, note] = useState("");
  const [failOpen, setFailOpen] = useState(routes.group_fail_open ?? false);
  const [groups, change] = useState<Group[]>(routes.groups ?? []);
  const [search, find] = useState("");
  const [revision, bump] = useState(0);
  const [files, update] = useState<List[]>(routes.lists ?? []);
  const [detectLimit, setDetectLimit] = useState(2000);
  const [clients, setClients] = useState<import("./Settings").Client[]>([]);
  const [devices, setDevices] = useState<string[]>([]);
  useEffect(() => {
    window
      .veyraSettings?.()
      .then((options) => {
        setDevices(options.devices ?? []);
        setDetectLimit(options.detect_limit ?? 2000);
        setClients(options.clients ?? []);
      })
      .catch(() => setDevices([]));
  }, []);
  const bound = files.filter((f) => f.interface);
  function swap(a: List, b: List) {
    update(files.map((f) => (f === a ? b : f === b ? a : f)));
  }
  async function upload(file: File) {
    set(true);
    note("");
    try {
      if (file.size > 4194304) throw Error();
      const lines = (await file.text())
        .split(/\r?\n/)
        .map((s) => s.split("#")[0].trim())
        .filter((s) => s && !s.startsWith("//"))
        .join(" ");
      const items = [
        ...new Set(
          parse(lines).map((s) => s.toLowerCase().replace(/^\*\./, "")),
        ),
      ];
      if (
        !items.length ||
        file.name.length > 150 ||
        files.some((f) => f.name === file.name)
      )
        throw Error();
      const entry: List = { name: file.name, proxy: [], networks: [] };
      for (const s of items) {
        if (s.startsWith("geosite:")) entry.proxy.push(s);
        else if (s.includes(":") || /^\d+(\.\d+){3}(\/\d+)?$/.test(s))
          entry.networks.push(s);
        else if (/^[a-z0-9._-]+$/.test(s)) entry.proxy.push(s);
        else throw Error();
      }
      update([...files, entry]);
      note(t("Файл добавлен в черновик.", "File added to draft."));
    } catch {
      note(
        t(
          "Проверьте формат, размер и уникальность имени файла.",
          "Check format, size and unique filename.",
        ),
      );
    } finally {
      set(false);
    }
  }

  const [draft, edit] = useState(
    () =>
      Object.fromEntries(
        keys.map((k) => [k, (routes[k] ?? []).join("\n")]),
      ) as Record<Field, string>,
  );

  async function load() {
    set(true);
    try {
      const lists = await window.veyra_importlists!();
      if (!lists.proxy || !lists.networks) throw Error();
      bump((v) => v + 1);
      if (lists.lists)
        update((old) => {
          const incoming = new Map(lists.lists!.map((l) => [l.name, l]));
          return [
            ...old.map((f) => {
              const fresh = incoming.get(f.name);
              incoming.delete(f.name);
              return fresh
                ? { ...f, proxy: fresh.proxy, networks: fresh.networks }
                : f;
            }),
            ...incoming.values(),
          ];
        });
      edit((old) => ({
        ...old,
        ...Object.fromEntries(
          (["proxy", "networks"] as const).map((k) => [
            k,
            [...new Set([...parse(old[k]), ...lists[k]!])].join("\n"),
          ]),
        ),
      }));
      note(
        t(
          "Списки добавлены в черновик. Проверьте и сохраните.",
          "Lists merged into draft. Review and save.",
        ),
      );
    } catch {
      note(
        t(
          "Импорт не удался. Проверьте Podkop и доступ к спискам.",
          "Import failed. Check Podkop and list access.",
        ),
      );
    } finally {
      set(false);
    }
  }
  const next = useMemo(
    () => ({
      ...Object.fromEntries(
        keys.map((k) => [k, [...new Set(parse(draft[k]))]]),
      ),
      lists: files,
      groups,
      group_fail_open: groups.length > 0 && failOpen,
    }),
    [draft, files, groups, failOpen],
  );
  const [hostQuery, setHostQuery] = useState("");
  const [hostCount, showHosts] = useState(50);
  const matches = (detected ?? []).filter((host) =>
    host.includes(hostQuery.trim().toLowerCase()),
  );
  const manual = new Map<string, string>();
  if (matches.length)
    for (const key of ["proxy", "direct", "block"] as const) {
      for (const entry of parse(draft[key]))
        manual.set(entry.toLowerCase().replace(/^\*\./, ""), fields[key]);
    }
  return (
    <>
      {section === "routing" && running && detected && (
        <section className="diag">
          <h2>Auto Detect · {detected.length}/{detectLimit}</h2>
          <p>
            {t(
              "После проверки связи список сохраняется на роутере. Правила действуют только для точных имён. Перенос в черновик охватит и поддомены.",
              "Saved on the router after connectivity checks. Rules match exact hosts. Draft rules also cover subdomains.",
            )}
          </p>
          <button onClick={refreshDetected}>
            {t("Обновить список", "Refresh list")}
          </button>
          {(detected.length > 50 || hostQuery) && (
            <input
              type="search"
              aria-label={t("Поиск Auto Detect", "Search Auto Detect")}
              placeholder={t("Найти домен", "Find domain")}
              value={hostQuery}
              onChange={(e) => {
                setHostQuery(e.target.value);
                showHosts(50);
              }}
            />
          )}
          {matches.slice(0, hostCount).map((host) => (
            <div key={host}>
              <strong>{host}</strong>
              {manual.has(host) ? (
                <span aria-live="polite">
                  {t("В правилах", "In rules")} · {manual.get(host)}
                </span>
              ) : (
                (["proxy", "direct"] as const).map((key) => {
                  const label =
                    key === "proxy"
                      ? t("Через прокси", "Proxy")
                      : t("Напрямую", "Direct");
                  return (
                    <button
                      key={key}
                      disabled={pending}
                      aria-label={label + " · " + host}
                      onClick={() =>
                        edit({
                          ...draft,
                          [key]: [draft[key], host].filter(Boolean).join("\n"),
                        })
                      }
                    >
                      {label}
                    </button>
                  );
                })
              )}
              <button
                aria-label={t("Убрать ", "Remove ") + host}
                onClick={() => forgetDetected(host)}
              >
                {t("Удалить из Auto Detect", "Remove from Auto Detect")}
              </button>
            </div>
          ))}
          {matches.length > hostCount && (
            <button onClick={() => showHosts(hostCount + 50)}>
              {t("Показать ещё", "Show more")} · {hostCount}/{matches.length}
            </button>
          )}
          {hostQuery && !matches.length && (
            <p>{t("Нет совпадений", "No matches")}</p>
          )}
        </section>
      )}
      <details hidden={section !== "lists"} className="routeFile">
        <summary>
          {t("Списки по HTTPS", "HTTPS lists")} · {remote.length}/64
        </summary>
        <p>
          {t(
            "TXT по одному домену или CIDR в строке. Обновляется сохранённый каталог. Для включения изменений примените маршруты. Ручные правки внутри такого списка заменяются при обновлении.",
            "TXT with one domain or CIDR per line. Updates the saved catalog. Apply routes to activate changes. Refresh replaces manual edits within the list.",
          )}
        </p>
        {secure ? (
          <form
            className="settings"
            onSubmit={(e) => {
              e.preventDefault();
              const fields = new FormData(e.currentTarget);
              fetchList({
                name: fields.get("name"),
                url: fields.get("url"),
                hours: Number(fields.get("hours")),
              });
            }}
          >
            <label>
              Geo-Aggregator
              <select value={category} onChange={e => chooseCategory(e.target.value)}>
                <option value="">{t("Своя ссылка", "Custom URL")}</option>
                {["Discord", "GitHub", "Netflix", "OpenAI", "Spotify", "Telegram", "YouTube"].map(name =>
                  <option key={name} value={name.toLowerCase()}>{name}</option>)}
              </select>
            </label>
            <label>
              {t("Имя HTTPS-списка", "HTTPS list name")}
              <input key={category} defaultValue={category ? "GA-" + category : ""} name="name" required maxLength={100} />
            </label>
            <label>
              HTTPS URL
              <input
                key={category}
                type={category ? "url" : "password"}
                readOnly={!!category}
                defaultValue={category ? "https://ground-zerro.github.io/Geo-Aggregator/source/" + category[0] + "/" + category + ".txt" : ""}
                autoComplete="off"
                name="url"
                required
                pattern="https://.+"
                maxLength={4096}
              />
            </label>
            <label>
              {t("Обновлять каждые, ч", "Refresh every, h")}
              <select name="hours" defaultValue="24">
                {[1, 6, 12, 24, 168].map((h) => (
                  <option key={h}>{h}</option>
                ))}
              </select>
            </label>
            <button disabled={pending || remote.length >= 64}>
              {t("Загрузить и сохранить", "Download and save")}
            </button>
          </form>
        ) : (
          <small>
            {t(
              "Откройте LuCI по HTTPS для ввода ссылки.",
              "Open LuCI over HTTPS to enter a URL.",
            )}
          </small>
        )}
        {remote.map((l) => (
          <p key={l.name}>
            {l.name} · {l.hours} {t("ч", "h")} ·{" "}
            {new Date(l.updated * 1000).toLocaleString()}{" "}
            <button
              type="button"
              disabled={pending}
              onClick={() => fetchList({ name: l.name })}
            >
              {t("Обновить список", "Refresh list")}
            </button>
          </p>
        ))}
      </details>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const live =
            (e.nativeEvent as SubmitEvent).submitter?.getAttribute("name") ===
            "live";
          if (new TextEncoder().encode(JSON.stringify(next)).length > 4194304) {
            note(t("Правила превышают лимит 4 МиБ.", "Rules exceed 4 MiB."));
            return;
          }
          save(next, live);
        }}
      >
        <div hidden={section !== "routing"}>
        <h2>{t("Выборочная маршрутизация", "Selective routing")}</h2>
        <p>
          {t(
            "По умолчанию LAN идёт напрямую. Сначала действуют блокировки и прямые домены, затем правила устройств, группы, интерфейсы и общий прокси. Закрепите адреса устройств в DHCP. Локальный SOCKS использует прокси.",
            "LAN defaults to direct. Blocks and direct domains take priority, then device rules, groups, interfaces and the default proxy. Reserve device IPs in DHCP. Local SOCKS uses the proxy.",
          )}
        </p>
        <small>
          {t(
            "example.org и *.example.org охватывают сам домен и все поддомены. Достаточно одной записи.",
            "example.org and *.example.org cover the domain and all subdomains. One entry is enough.",
          )}
        </small>
        <details className="groups">
          <summary>GeoSite · GeoIP</summary>
          <Geodata />
          <small>
            {t(
              "Выбор меняет черновик прокси. Установка баз сама по себе не меняет маршруты.",
              "Selections edit the proxy draft. Installing databases alone leaves routes unchanged.",
            )}
          </small>
          {(["proxy", "networks"] as const).map((key) => {
            const domains = key === "proxy";
            const items = parse(draft[key]);
            const selected = new Set(items.map((item) => item.toLowerCase()));
            return (
              <fieldset key={key} className="geoChoices">
                <legend>
                  {domains
                    ? t("Сервисы", "Services")
                    : t(
                        "Страны назначения по IP",
                        "Destination countries by IP",
                      )}
                </legend>
                {(domains
                  ? [
                      "YouTube",
                      "Discord",
                      "GitHub",
                      "Telegram",
                      "Instagram",
                      "OpenAI",
                      "Spotify",
                      "Netflix",
                      "Twitter",
                      "TikTok",
                      "Facebook",
                      "WhatsApp",
                      "Reddit",
                      "Twitch",
                      "Steam",
                      "Microsoft",
                      "Google",
                    ]
                  : ["DE", "SE"]
                ).map((name) => {
                  const value =
                    (domains ? "geosite:" : "geoip:") + name.toLowerCase();
                  return (
                    <label key={value}>
                      <input
                        type="checkbox"
                        disabled={pending}
                        checked={selected.has(value)}
                        onChange={(e) =>
                          edit({
                            ...draft,
                            [key]: e.target.checked
                              ? [draft[key], value].filter(Boolean).join("\n")
                              : items
                                  .filter(
                                    (item) => item.toLowerCase() !== value,
                                  )
                                  .join("\n"),
                          })
                        }
                      />
                      {name}
                    </label>
                  );
                })}
              </fieldset>
            );
          })}
          <small>
            {t(
              "Проверка пересечений не раскрывает базы.",
              "The overlap check does not expand databases.",
            )}
          </small>
        </details>
        {(parse(draft.block).length > 0 ||
          parse(draft.networks).some(isGeoIP) ||
          files.some((f) => !f.disabled && f.networks.some(isGeoIP))) && (
          <p aria-live="polite">
            {t(
              "GeoIP или блокировка доменов отключают гибридный режим. Xray будет проверять и игровой трафик. Перезапуск ядра может прервать игру. Правила прямого выхода сохраняются.",
              "GeoIP or domain blocking disables hybrid bypass. Xray will inspect game traffic too. Restarting Xray may disconnect games. Direct routes still apply.",
            )}
          </p>
        )}
        </div>
        <details hidden={section !== "devices"} className="groups">
          <summary>
            {t("Устройства DHCP", "DHCP clients")} · {clients.length}
          </summary>
          <small>
            {t(
              "Активность по таблице соседей. Закрепите IP в DHCP. Выбор меняет черновик для всего трафика устройства. Блокировки и прямые домены имеют приоритет.",
              "Activity comes from the neighbor table. Reserve DHCP addresses. Selection edits the draft for all traffic from this client. Block and direct domains take priority.",
            )}
          </small>
          {clients.some((c) => c.observed != null || c.week != null) && (
            <small>
              {t(
                "Оценка по IPv4 TCP/UDP в памяти роутера. Короткие соединения между замерами могут не учитываться.",
                "Estimated IPv4 TCP/UDP traffic in router memory. Short connections between samples may be missed.",
              )}
            </small>
          )}
          {clients.map((c) => (
            <label key={c.mac + c.ip}>
              <strong>{c.name === "*" ? c.ip : c.name}</strong> {c.ip} · {c.mac}{" "}
              ·{" "}
              {c.recent
                ? t("Недавно активно", "Recently active")
                : t("Есть аренда", "Leased")}
              {c.bytes != null && c.bytes >= 0 && (
                <small>
                  {t("Текущие соединения", "Tracked connections")} ·{" "}
                  {(c.bytes / 1048576).toFixed(2)} MiB
                </small>
              )}
              {c.week != null && c.sampled && (
                <small>
                  {t("Текущий час", "Current hour")} · {((c.hour ?? 0) / 1048576).toFixed(2)} MiB
                  {" · "}{t("7 дней", "7 days")} · {(c.week / 1048576).toFixed(2)} MiB
                  {c.partial && t(" · неполные данные", " · partial data")}
                </small>
              )}
              {c.observed != null && c.sampled && (
                <small>
                  {t("Учтено за 24 ч", "Observed over 24h")} ·{" "}
                  {(c.observed / 1048576).toFixed(2)} MiB ·{" "}
                  {new Date(c.sampled * 1000).toLocaleTimeString()}
                  {c.partial && t(" · неполные данные", " · partial data")}
                </small>
              )}
              <select
                aria-label={t("Маршрут ", "Route ") + c.ip}
                value={
                  parse(draft.bypass_devices).includes(c.ip)
                    ? "bypass_devices"
                    : parse(draft.proxy_devices).includes(c.ip)
                      ? "proxy_devices"
                      : ""
                }
                onChange={(e) => {
                  const next = { ...draft };
                  for (const k of [
                    "bypass_devices",
                    "proxy_devices",
                  ] as const) {
                    const values = parse(draft[k]).filter((ip) => ip !== c.ip);
                    if (e.target.value === k) values.push(c.ip);
                    next[k] = values.join("\n");
                  }
                  edit(next);
                }}
              >
                <option value="">{t("По правилам", "Follow rules")}</option>
                <option value="bypass_devices">
                  {t("Напрямую", "Direct")}
                </option>
                <option value="proxy_devices">
                  {t("Через прокси", "Proxy")}
                </option>
              </select>
            </label>
          ))}
        </details>
        <div hidden={section !== "lists"}>
        <h2>{t("Списки маршрутизации", "Routing lists")}</h2>
        <span>
          {t(
            "TXT · домены, IP и CIDR по одному на строку. Лимит всех правил 4 МиБ.",
            "TXT · one domain, IP or CIDR per line. All rules combined up to 4 MiB.",
          )}
        </span>
        <input
          type="file"
          aria-label={t("Добавить файл", "Add file")}
          disabled={pending}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void upload(f);
          }}
        />
        {files.length > 0 && (
          <input
            type="search"
            value={search}
            onChange={(e) => find(e.target.value)}
            placeholder={t("Поиск по спискам", "Search lists")}
            aria-label={t("Поиск по спискам", "Search lists")}
          />
        )}
        {files.map((f) => {
          const q = search.trim().toLowerCase();
          const hits = q
            ? [...f.proxy, ...f.networks, ...(f.sources ?? [])].filter((v) =>
                v.toLowerCase().includes(q),
              )
            : [];
          if (q && !hits.length && !f.name.toLowerCase().includes(q))
            return null;
          const index = bound.indexOf(f);
          const owner = groups.find((g) => g.lists.includes(f.name));
          const patch = (part: Partial<List>) =>
            update(files.map((v) => (v === f ? { ...f, ...part } : v)));
          return (
            <details
              key={revision + ":" + f.name}
              className="routeFile"
              open={!!q}
            >
              <summary>
                {f.name} · {f.proxy.length} {t("доменов", "domains")} ·{" "}
                {f.networks.length} IP {f.interface && "→ " + f.interface}{" "}
                {f.disabled && t(" · Выкл", " · Off")}
              </summary>
              <button
                type="button"
                role="switch"
                aria-label={f.name}
                aria-checked={!f.disabled}
                disabled={pending}
                onClick={() => patch({ disabled: !f.disabled || undefined })}
              >
                {f.disabled
                  ? t("Включить список", "Enable list")
                  : t("Выключить список", "Disable list")}
              </button>
              <label>
                {t("Выход для списка", "List destination")}
                <select
                  disabled={pending || !!owner}
                  value={f.interface ?? ""}
                  onChange={(e) =>
                    patch({ interface: e.target.value || undefined })
                  }
                >
                  <option value="">
                    {owner
                      ? t("Группа", "Group") + " · " + owner.name
                      : t("Общий прокси", "Default proxy")}
                  </option>
                  {f.interface && !devices.includes(f.interface) && (
                    <option value={f.interface}>
                      {f.interface} · {t("Не найден", "Not found")}
                    </option>
                  )}
                  {devices.map((name) => (
                    <option value={name} key={name}>
                      {t("Интерфейс", "Interface")} · {name}
                    </option>
                  ))}
                </select>
              </label>
              {f.interface && (
                <small>
                  {t(
                    "Трафик пойдёт через выбранное устройство без прокси Veyra. При отключении перехвата LAN действуют маршруты роутера.",
                    "Traffic uses this device without the Veyra proxy. Router routes apply when LAN interception stops.",
                  )}
                </small>
              )}
              {f.interface && bound.length > 1 && (
                <div>
                  <button
                    type="button"
                    disabled={pending || index === 0}
                    onClick={() => swap(f, bound[index - 1])}
                  >
                    {t("↑ Выше", "↑ Move up")}
                  </button>{" "}
                  <button
                    type="button"
                    disabled={pending || index === bound.length - 1}
                    onClick={() => swap(f, bound[index + 1])}
                  >
                    {t("↓ Ниже", "↓ Move down")}
                  </button>
                </div>
              )}
              {owner && (
                <small>
                  {t(
                    "Сначала отвяжите список от группы.",
                    "Unassign the list from its group first.",
                  )}
                </small>
              )}
              {q ? (
                <pre>
                  {hits.join("\n") || t("Совпадение в названии", "Name match")}
                </pre>
              ) : (
                <>
                  <label>
                    {t(
                      "Весь трафик устройств · IPv4, IPv6 ULA, CIDR",
                      "All traffic from devices · IPv4, IPv6 ULA, CIDR",
                    )}
                    <textarea
                      disabled={pending}
                      defaultValue={f.sources?.join("\n") ?? ""}
                      onChange={(e) =>
                        patch({ sources: [...new Set(parse(e.target.value))] })
                      }
                    />
                  </label>
                  {(["proxy", "networks"] as const).map((key) => (
                    <label key={key}>
                      {key === "proxy"
                        ? t("Домены списка", "List domains")
                        : t("IP и CIDR списка", "List IPs and CIDRs")}
                      <textarea
                        disabled={pending}
                        defaultValue={f[key].join("\n")}
                        onChange={(e) =>
                          patch({ [key]: [...new Set(parse(e.target.value))] })
                        }
                      />
                    </label>
                  ))}
                </>
              )}
              <button
                type="button"
                disabled={pending || !!owner}
                onClick={() => update(files.filter((v) => v !== f))}
              >
                {t("Убрать из черновика", "Remove from draft")}
              </button>
            </details>
          );
        })}
        {window.veyra_importlists && (
          <button type="button" disabled={pending} onClick={load}>
            {pending
              ? t("Загрузка…", "Loading…")
              : t("Импорт из Podkop · main", "Import Podkop · main")}
          </button>
        )}
        </div>
        <span aria-live="polite">{message}</span>
        <div hidden={section !== "groups"} onInvalidCapture={e => {
          const input = e.target as HTMLInputElement;
          if (section !== "groups") {
            e.preventDefault();
            showGroups();
            requestAnimationFrame(() => input.reportValidity());
          }
        }}>
        <Groups
          groups={groups}
          change={change}
          servers={servers}
          pinned={pinned}
          lists={files.filter((f) => !f.interface).map((f) => f.name)}
        />
        {groups.length > 0 && (
          <section className="groups">
            <h3>
              {t(
                "При отказе группы и резерва",
                "When a group and its reserve fail",
              )}
            </h3>
            <label>
              <input
                type="checkbox"
                checked={failOpen}
                disabled={pending}
                onChange={(e) => setFailOpen(e.target.checked)}
              />
              {t(
                "Разрешить прямой выход для всех групп",
                "Allow direct fallback for all groups",
              )}
            </label>
            <p>
              {failOpen
                ? t(
                    "Сайты увидят ваш обычный IP, если группа и её резерв недоступны.",
                    "Sites will see your regular IP if a group and its reserve are unavailable.",
                  )
                : t(
                    "Xray заблокирует запросы к спискам недоступной группы.",
                    "Xray will block requests matching the unavailable group’s lists.",
                  )}{" "}
              {t(
                "При отключении перехвата LAN трафик всё равно пойдёт напрямую.",
                "If LAN interception stops, traffic still goes direct.",
              )}
            </p>
          </section>
        )}
        </div>
        {(section === "routing" || section === "devices") && <h2>{t("Мои правила", "My rules")}</h2>}
        {keys.filter(k => k.endsWith("_devices") ? section === "devices" : section === "routing").map((k) => (
          <label key={k}>
            {fields[k]}
            <span>{parse(draft[k]).length}</span>
            <textarea
              aria-label={fields[k]}
              spellCheck={false}
              disabled={pending}
              value={draft[k]}
              onChange={(e) => edit({ ...draft, [k]: e.target.value })}
            />
          </label>
        ))}
        <small>{t("Группы, маршруты, списки и устройства сохраняются вместе. При выходе из этих разделов черновик сбрасывается.", "Groups, routing, lists and devices save together. Leaving these sections discards the draft.")}</small>
        <RouteChanges saved={routes} draft={next} servers={servers} />
        <RouteAudit rules={next} pinned={pinned} />
        <button disabled={pending}>
          {t("Сохранить маршруты", "Save routes")}
        </button>{" "}
        {running && (
          <button disabled={pending} className="accent" name="live">
            {t(
              "Сохранить и применить без перезапуска",
              "Save and apply without restart",
            )}
          </button>
        )}
      </form>
    </>
  );
}
