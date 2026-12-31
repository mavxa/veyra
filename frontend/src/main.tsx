import { Transport, type Options, type Capabilities } from "./Transport";
import type { GeoStatus } from "./Geodata";
import { Usage } from "./Usage";
import { Events, type RecentEvent } from "./Events";
import { HolidayButton, Holidays } from "./Holiday";
import { Brand } from "./Brand";
import { Connection, sample } from "./Connection";
import { QuickImport } from "./QuickImport";
import { Subscriptions } from "./Subscriptions";
import { ImportQr } from "./ImportQr";
import { Inspector, type Inspection } from "./Inspector";
import { Diagnostics } from "./Diagnostics";
import { Routes, type Rules } from "./Routes";
import { usePreference } from "./history";
import { t } from "./lang";
import { read, save } from "./history";
import { Settings } from "./Settings";
import { useLatency, type History } from "./useLatency";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

type NodeRow = {
  id: string;
  name: string;
  source: string;
  region: string;
  protocol: string;
  transport: string;
  xhttpMode?: string;
  xmux?: boolean;
  options?: Options;
  capabilities?: Capabilities;
  enabled: boolean;
  eligible: boolean;
  reason?: string;
};
type Source = {
  usage?: { title?: string };
  name: string;
  count: number;
  manual: boolean;
  online: boolean;
  hours: number;
  countries: string[];
  exclude: string[];
  updated: number;
};
type State = Inspection & {
  geo?: GeoStatus;
  missingTransport?: string[];
  live?: boolean;
  favorites?: string[] | null;
  favoriteMode?: string;
  nodes: NodeRow[];
  sources: Source[];
  selected: string | null;
  outbounds: number;
  detected?: string[];
  poolDelta?: {
    loaded: number;
    added: number;
    removed: number;
    addedIds?: string[];
    removedIds?: string[];
  };
  routeVersion?: string;
  remoteLists?: { name: string; hours: number; updated: number }[];
  routes: Rules;
  error?: string;
};
declare global {
  interface Window {
    veyraMetrics?: () => Promise<{
      events?: RecentEvent[];
      settingsRecovery?: "restored" | "skipped" | "unchanged";
      startup?: "checking" | "restored" | "idle";
      reverted?: boolean;
      boot?: boolean;
      autoPool?: number | null;
      selection?: {
        why: "best" | "margin" | "confirm" | "hold" | "initial" | "score" | "failed";
        pending?: string;
        score?: number;
        other?: { id: string; score: number } | null;
        threshold: number;
      } | null;
      activeId?: string | null;
      running: boolean;
      mode: string;
      uptimeSeconds?: number | null;
      proxyBytes?: { up: number; down: number } | null;
      sockets: number;
      bytes: number | null;
      packets: number | null;
    }>;
    veyraBoot?: (
      enabled: boolean,
    ) => Promise<{ boot?: boolean; conflict?: boolean }>;
    veyraApply?: () => Promise<{ started: boolean; conflict?: boolean }>;
    veyraRequest?: (action: string, args: object) => Promise<State>;
  }
}
const request = window.veyraRequest;
const split = (s: string) =>
  s
    .split(/[,\n]/)
    .map((v) => v.trim())
    .filter(Boolean);
const fallbackLabel = (s: string) =>
  s === "@manual" ? t("Мои ключи", "My keys") : s;
const tabs = [
  t("Серверы", "Servers"),
  t("Подписки", "Subscriptions"),
  t("Маршруты", "Routing"),
  t("Настройки", "Settings"),
  t("Диагностика", "Diagnostics"),
  t("Статистика", "Statistics"),
  t("Обзор", "Overview"),
  t("Группы", "Groups"),
  t("Списки", "Lists"),
  t("Устройства", "Devices"),
  "DNS",
  t("Журналы", "Logs"),
];
const errors: Record<string, string> = {
  "missing hop": t("Этот узел нужен для цепочки. Сначала измените маршрут подключения.", "This server is required by a chain. Change the connection first."),
  "transport conflict": t("После обновления у одного узла окажутся разные настройки соединения. Проверьте их перед повтором.", "The updated server would have conflicting connection settings. Review them before retrying."),
  "invalid hop": t("Выберите независимый первый узел.", "Choose an independent first hop."),
  "invalid fragment": t("Фрагментация доступна только для TLS без цепочки.", "Fragmentation requires a compatible TLS profile without a chain."),
  "invalid noise": t("Шум доступен только для Hysteria2 без obfs.", "Noise requires Hysteria2 without obfs."),
  "invalid mux": t("Режим Mux недоступен для этого профиля.", "Mux is unavailable for this profile."),
  "invalid fingerprint": t("Профиль не поддерживает этот отпечаток.", "This fingerprint is unavailable for this profile."),
  "source already exists": t("Это имя уже занято.", "Source name already exists."),
  "source limit": t("Достигнут лимит подписок.", "Subscription limit reached."),
  "duplicate subscription": t("Эта ссылка уже добавлена.", "This URL already exists."),
  "pinned subscription": t("Сначала открепите сервер этой подписки.", "Unpin the server from this subscription first."),

  "empty list": t(
    "Список пуст. Предыдущий сохранён.",
    "Empty list. Previous version retained.",
  ),
  "no matching favorites": t(
    "В предыдущем снимке нет однозначных совпадений. Изменения не внесены.",
    "No unique matches in the previous snapshot. Nothing changed.",
  ),
  "no backup": t(
    "Предыдущий снимок недоступен.",
    "No previous snapshot is available.",
  ),
  "state changed": t(
    "Каталог изменился. Перечитайте его перед повтором.",
    "Catalog changed. Reload it before retrying.",
  ),
  "no enabled favorites": t(
    "Оставьте хотя бы один включённый сервер в избранном или смените режим в настройках.",
    "Keep one enabled favorite or change the mode in Settings.",
  ),
  "no eligible servers": t(
    "Оставьте хотя бы один доступный узел. Если закреплён сервер, сначала включите автовыбор.",
    "Keep at least one available server. Unpin the selected server first.",
  ),
  "Xray rejected candidate": t(
    "Xray отклонил конфигурацию. Изменения не записаны.",
    "Xray rejected the configuration. Changes were not saved.",
  ),
  "Xray unavailable": t(
    "Не найден исполняемый файл Xray.",
    "Xray executable not found.",
  ),
  "invalid subnet": t(
    "Проверьте IP и длину префикса CIDR.",
    "Check IP addresses and CIDR prefixes.",
  ),
  "configured limit": t("Достигнут лимит в настройках роутера.", "Router limit reached. Check Settings."),
  "low memory": t("Для добавления правил нужно 32 МиБ свободной памяти.", "Adding rules requires 32 MiB of available RAM."),
  "route limit": t(
    "Не более 100 000 записей, 256 списков и 4 МиБ правил.",
    "Limit of 100,000 entries, 256 lists and 4 MiB of rules.",
  ),
  "invalid interface": t(
    "Проверьте имя сетевого устройства.",
    "Check the network device name.",
  ),
  "invalid list name": t("Проверьте имена списков.", "Check list names."),
  "invalid group": t(
    "Проверьте уникальность названий, серверы и списки групп.",
    "Check group names, members and lists.",
  ),
  "invalid domain": t(
    "Укажите домены без протокола и пути.",
    "Enter domains without scheme or path.",
  ),
};

const icons = {
  servers: "M3 4h18v6H3zM3 14h18v6H3zM6 7h2M6 17h2",
  sources:
    "M3 5a9 3 0 1 0 18 0a9 3 0 1 0-18 0v14a9 3 0 0 0 18 0V5M3 12a9 3 0 0 0 18 0",
  routes:
    "M5 8a3 3 0 1 0 0-6a3 3 0 1 0 0 6M19 22a3 3 0 1 0 0-6a3 3 0 1 0 0 6M8 5h9a3.5 3.5 0 0 1 0 7H7a3.5 3.5 0 0 0 0 7h9",
  search: "M18 10a8 8 0 1 1-16 0a8 8 0 1 1 16 0M16 16l6 6",
  refresh: "M21 4v6h-6M3 20v-6h6M21 10a9 9 0 0 0-17-2M3 14a9 9 0 0 0 17 2",
  undo: "M3 4v6h6M3 10a9 9 0 1 1 1 7",
  apply: "M21 12a9 9 0 1 1-6-8.5M9 11l3 3 9-10",
  pin: "M7 3h10l-2 3v5l4 4H5l4-4V6zM12 15v7",
};
function Icon({ path }: { path: string }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}
const reasons: Record<string, string> = {
  "invalid SS key": t("Проверьте длину ключа Shadowsocks 2022.", "Check the Shadowsocks 2022 key length."),
  "unsupported Hysteria2 obfs": t("Нужен Salamander с паролем или профиль без obfs.", "Use Salamander with a password or a profile without obfs."),
  "unsupported SS": t(
    "Метод или плагин SS не поддерживается",
    "Unsupported SS method or plugin",
  ),
  "unsupported VMess": t("Нужен VMess AEAD", "VMess AEAD required"),
  excluded: t("Исключён правилами", "Excluded by policy"),
  chain: t("Нужна цепочка", "Chain required"),
  extra: t("Некорректные параметры XHTTP", "Invalid XHTTP settings"),
  "unsupported extra": t(
    "Неподдерживаемые параметры XHTTP",
    "Unsupported XHTTP options",
  ),
  "xhttp mode": t("Неизвестный режим XHTTP", "Unknown XHTTP mode"),
  "unsupported options": t(
    "Параметры не поддерживаются",
    "Unsupported options",
  ),
};
function Stability({ rows }: { rows?: History[string] }) {
  const [point, position] = useState<{ left: number; top: number } | null>(
    null,
  );
  useEffect(() => {
    if (!point) return;
    const hide = () => position(null);
    window.addEventListener("scroll", hide, true);
    return () => window.removeEventListener("scroll", hide, true);
  }, [point]);
  if (!rows?.length) return null;
  function show(el: HTMLElement) {
    const r = el.getBoundingClientRect();
    position({
      left: Math.max(8, Math.min(innerWidth - 262, r.left)),
      top:
        r.bottom + 202 < innerHeight ? r.bottom + 6 : Math.max(6, r.top - 198),
    });
  }
  const peak = Math.max(1, ...rows.map(([, ms]) => ms ?? 0));
  const ok = rows.filter(([, ms]) => ms != null).length;
  const summary =
    t("Успешные проверки", "Successful checks") + " " + ok + "/" + rows.length;
  return (
    <span
      className="stability"
      tabIndex={0}
      role="img"
      aria-label={summary}
      onMouseEnter={(e) => show(e.currentTarget)}
      onMouseLeave={() => position(null)}
      onFocus={(e) => show(e.currentTarget)}
      onBlur={() => position(null)}
      onKeyDown={(e) => {
        if (e.key === "Escape") position(null);
      }}
    >
      {point && (
        <span role="tooltip" className="pingTip" style={point}>
          <strong>{summary}</strong>
          {rows
            .slice(-12)
            .reverse()
            .map(([time, ms], i) => (
              <span key={i}>
                {new Date(time * 1000).toLocaleTimeString([], {
                  hour12: false,
                })}{" "}
                <b>{ms == null ? "×" : ms + t(" мс", " ms")}</b>
              </span>
            ))}
        </span>
      )}
      <svg width="72" height="22" viewBox="0 0 72 22" aria-hidden="true">
        {rows.slice(-12).map(([, ms], i) => {
          const h = ms === null ? 21 : Math.max(3, (19 * ms) / peak);
          return (
            <rect
              key={i}
              x={i * 6}
              y={22 - h}
              width="4"
              height={h}
              rx="1"
              fill={
                ms === null ? "var(--error-color,#e56758)" : "var(--accent)"
              }
            />
          );
        })}
      </svg>
      {Math.round((100 * ok) / rows.length)}%
    </span>
  );
}
function PoolChanges({
  data,
  latency,
  activeId,
  label,
}: {
  data: State;
  latency: ReturnType<typeof useLatency>;
  activeId?: string | null;
  label: (source: string) => string;
}) {
  const [expanded, expand] = useState(false);
  const delta = data.poolDelta;
  if (!delta) return null;
  const added = delta.addedIds ?? [],
    removed = delta.removedIds ?? [];
  const nodes = new Map(
    expanded ? data.nodes.map((n) => [n.id, n] as const) : [],
  );
  const answered = added.filter((id) => typeof latency.results[id] === "number").length;
  const tested = added.filter((id) => latency.results[id] !== undefined).length;
  const losingActive = !!activeId && removed.includes(activeId);
  const row = (id: string, adding: boolean) => {
    const node = nodes.get(id);
    const result = latency.results[id];
    return (
      <li key={id}>
        <span>
          {adding ? "+" : "−"}{" "}
          {node
            ? node.name + " · " + label(node.source)
            : t("Вне каталога", "Outside catalog") + " · " + id.slice(0, 8)}
        </span>
        {adding && (
          <b>
            {latency.current.includes(id)
              ? t("Замер…", "Testing…")
              : typeof result === "number"
                ? result + t(" мс", " ms")
                : (result ?? "—")}
          </b>
        )}
        {!adding && id === activeId && (
          <b>{t("Сейчас активен", "Active now")}</b>
        )}
      </li>
    );
  };
  return (
    <section className="poolChanges">
      <p role="status">
        {t("В Xray", "In Xray")} {delta.loaded} ·{" "}
        {t("в каталоге", "in catalog")} {data.outbounds} · +{delta.added} / −
        {delta.removed}.{" "}
        {t(
          "Применение каталога прервёт соединения.",
          "Applying the catalog interrupts connections.",
        )}
      </p>
      {losingActive && (
        <p role="alert">
          {t(
            "Текущий сервер выйдет из автоподбора после применения.",
            "The active server will leave the automatic pool after applying.",
          )}
        </p>
      )}
      {!!(added.length || removed.length) && (
        <details onToggle={(e) => expand(e.currentTarget.open)}>
          <summary>{t("Изменения пула", "Pool changes")}</summary>
          {!!added.length && (
            <>
              <small>
                {t("HTTPS · ответили ", "HTTPS · responded ")}{answered}
                {t(" · ошибки ", " · failed ")}{tested - answered}
                {t(" · без замера ", " · untested ")}{added.length - tested}
                {" · "}{t("Без переключения сервера", "No server switch")}
              </small>
              <button
                type="button"
                disabled={!window.veyraProbe || !!latency.current}
                onClick={() => latency.check(added, "")}
              >
                {t("Проверить новые", "Test new servers")} · {added.length}
              </button>
              {latency.current && (
                <button type="button" onClick={latency.cancel}>
                  {t("Остановить проверку", "Stop checks")}
                </button>
              )}
            </>
          )}
          {expanded && (
            <ul>
              {added.map((id) => row(id, true))}
              {removed.map((id) => row(id, false))}
            </ul>
          )}
        </details>
      )}
    </section>
  );
}

function ServerName({ node }: { node: NodeRow }) {
  const flag = /^[A-Z]{2}$/.test(node.region)
    ? String.fromCodePoint(...[...node.region].map(c => 127397 + c.charCodeAt(0)))
    : "";
  return <>
    {flag && <img className="country" alt={node.region}
      src={new URL("./flags/" + node.region.toLowerCase() + ".svg", import.meta.url).href} />}
    <b>{(flag && node.name.startsWith(flag) && node.name.slice(flag.length).trim()) || node.name}</b>
  </>;
}

function App() {
  const [editing, editNode] = useState<NodeRow>();
  const inspectTarget = useRef<HTMLInputElement>(null);
  const [data, set] = useState<State>({
    nodes: [],
    sources: [],
    selected: null,
    outbounds: 0,
    routes: { block: [], direct: [] },
  });
  const [page, go] = useState(6),
    [holiday, setHoliday] = usePreference("holiday", false),
    [q, search] = usePreference("search", ""),
    [busy, wait] = useState(false),
    [msg, note] = useState("");
  const workspace = useRef<HTMLElement>(null);
  function openFromWorkspace(next: number) {
    go(next);
    // The shortcut disappears when the destination replaces the current view.
    requestAnimationFrame(() => workspace.current?.focus());
  }
  const feedNames = data.sources.filter(s => !s.manual).map(s => s.name);
  async function addSource(action: "add" | "subscribe", args: object) {
    if (!request) throw Error();
    const result = await request(action, args);
    if (result.error) return errors[result.error] ??
      (action === "subscribe" ? t("Ошибка загрузки", "Download failed") : t("Проверьте ключи", "Check the keys"));
    if (!Array.isArray(result.nodes)) throw Error();
    set(result);
    setPreview(undefined);
    return null;
  }
  async function previewSource(name: string) {
    if (!request || busy) return;
    wait(true);
    note("");
    try {
      const next = await request("refresh", { name, preview: true });
      if (next.error) {
        note(errors[next.error] ?? next.error);
        return;
      }
      const index = (rows: NodeRow[]) =>
        new Map(rows.filter((n) => n.source === name).map((n) => [n.id, n]));
      const before = index(data.nodes),
        after = index(next.nodes);
      const additions = [...after.values()].filter((n) => !before.has(n.id));
      const removals = [...before.values()].filter((n) => !after.has(n.id));
      const renamed = [...after.values()].filter(
        (n) => before.has(n.id) && before.get(n.id)?.name !== n.name,
      );
      setPreview({
        name,
        lines: [
          ...removals.map((n) => "− " + n.name),
          ...additions.map((n) => "+ " + n.name),
          ...renamed.map((n) => before.get(n.id)?.name + " → " + n.name),
        ],
        summary:
          "+" +
          additions.length +
          " / −" +
          removals.length +
          " / ↻" +
          renamed.length,
      });
    } catch {
      note(t("Не удалось получить подписку.", "Could not load subscription."));
    } finally {
      wait(false);
    }
  }
  const [preview, setPreview] = useState<{
    name: string;
    lines: string[];
    summary: string;
  }>();
  async function run(action: string, args: object = {}) {
    if (!request || busy) return false;
    wait(true);
    note("");
    try {
      const result = await request(action, args);
      if (result.error) {
        note(errors[result.error] ?? result.error);
        return false;
      }
      if (!Array.isArray(result.nodes)) throw Error();
      setPreview(undefined);
      set(result);
      if (action === "backup") {
        note(
          t(
            "Копия каталога сохранена на роутере.",
            "Catalog backed up on router.",
          ),
        );
        return true;
      }
      if (result.live) {
        note(
          t(
            "Применено без перезапуска. Открытые соединения сохраняют прежний маршрут.",
            "Applied without restart. Existing connections keep their route.",
          ),
        );
        void window
          .veyraMetrics?.()
          .then(recordMetrics)
          .catch(() => {});
      } else if (
        action === "fetch-list" ||
        (action === "routes" && result.live === undefined && metrics?.running)
      ) {
        note(
          t(
            "Каталог сохранён. Для активации выберите «Сохранить и применить без перезапуска».",
            "Catalog saved. Choose Save and apply without restart to activate.",
          ),
        );
      } else if (result.live === false) {
        if (action === "select") return "restart";
        note(
          t(
            "Каталог сохранён. Для активации нужен перезапуск Veyra. Он прервёт соединения.",
            "Catalog saved. Restart Veyra to activate changes. This interrupts connections.",
          ),
        );
      } else if (
        action !== "list" &&
        !(
          action === "favorites" &&
          result.favoriteMode === "all" &&
          (!data.favoriteMode || data.favoriteMode === "all")
        )
      )
        note(
          t(
            "Каталог сохранён. Нажмите «Применить и перезапустить», чтобы перезапустить Veyra.",
            "Catalog saved. Choose Apply and restart to restart Veyra.",
          ),
        );
      return true;
    } catch {
      note(
        t(
          "Нет ответа от LuCI. Перечитайте каталог перед повтором.",
          "LuCI did not respond. Reload the catalog before retrying.",
        ),
      );
      return false;
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    void run("list");
  }, []);
  const [rates, setRates] = useState<number[]>(
    () => read<{ rates: number[] }>("traffic")?.rates ?? [],
  );
  const [metrics, stats] = useState<ReturnType<typeof sample>>();
  const checking = useRef(false);
  function recordMetrics(response: Parameters<typeof sample>[0]) {
    if (response.startup && response.startup !== "checking" && checking.current) {
      // The trial may have reverted after the new process first appeared.
      void run("list");
    }
    checking.current = response.startup === "checking";
    const observed = performance.now();
    stats(old => sample(response, observed, old));
  }
  useEffect(() => {
    const load = window.veyraMetrics;
    if (!load) return;
    let previous = read<{ bytes: number; time: number; rates: number[] }>(
      "traffic",
    );
    let cancelled = false, inFlight = false;
    async function poll() {
      if (document.hidden || inFlight) return;
      inFlight = true;
      try {
        const response = await load!();
        if (cancelled) return;
        recordMetrics(response);
        const { bytes } = response,
          time = Date.now();
        if (bytes == null) return;
        const elapsed = previous ? time - previous.time : 0;
        if (
          previous &&
          bytes >= previous.bytes &&
          elapsed >= 1000 &&
          elapsed <= 30000
        ) {
          const rate = ((bytes - previous.bytes) * 1000) / elapsed;
          previous = {
            bytes,
            time,
            rates: [...previous.rates.slice(-29), rate],
          };
        } else if (!previous || bytes < previous.bytes)
          previous = { bytes, time, rates: [] };
        else previous = { bytes, time, rates: previous.rates };
        save("traffic", previous);
        setRates(previous.rates);
      } catch {
        if (!cancelled) {
          stats(undefined);
        }
      } finally {
        inFlight = false;
      }
    }
    void poll();
    document.addEventListener("visibilitychange", poll);
    const timer = setInterval(poll, page === 6 ? 5000 : 10000);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [page === 6]);
  const active = data.nodes.find((n) => n.id === metrics?.activeId);
  async function control(stop: boolean, node?: NodeRow | "auto") {
    if (node && metrics?.running) {
      if (
        !confirm(
          t(
            "Применить выбор и сохранённые маршруты для новых соединений?",
            "Apply selection and saved routes to new connections?",
          ),
        )
      )
        return;
      const outcome = await run("select", {
        id: node === "auto" ? "auto" : node.id,
        live: true,
      });
      if (outcome !== "restart") return;
      note(t(
        "Выбор сохранён. Для смены загруженных серверов нужен перезапуск.",
        "Selection saved. Changing the loaded servers requires a restart.",
      ));
    }
    const target = node === "auto" ? t("Автовыбор", "Automatic") : node?.name;
    if (
      busy ||
      !confirm(
        stop
          ? t(
              "Остановить Veyra? LAN вернётся к обычной маршрутизации.",
              "Stop Veyra and restore normal LAN routing?",
            )
          : (target ? target + " · " : "") +
              t(
                "Применить весь каталог и запустить Veyra? Перехваченные соединения прервутся. При сбое запуска возможен возврат к прежним серверам и правилам.",
                "Apply the entire catalog and start Veyra? Intercepted connections will drop. A failed startup may restore previous servers and rules.",
              ),
      )
    )
      return;
    if (
      node && !metrics?.running &&
      !(await run("select", { id: node === "auto" ? "auto" : node.id }))
    )
      return;
    wait(true);
    note("");
    try {
      if (stop) {
        if (!(await window.veyra_stop!()).stopped) throw Error();
      } else {
        const r = await window.veyraApply!();
        if (r.conflict) {
          note(t("Сначала остановите Podkop.", "Stop Podkop first."));
          return;
        }
        if (!r.started) throw Error();
      }
      stats(undefined);
      for (let i = 0; i < 5; i++) {
        await new Promise((resolve) => setTimeout(resolve, 700));
        const m = await window.veyraMetrics!();
        recordMetrics(m);
        if (!stop && m.startup === "checking") return;
        if (
          m.running !== stop &&
          (!node ||
            (node === "auto"
              ? m.autoPool != null &&
                (m.autoPool > 1 ||
                  (mode === "only"
                    ? enabledFavorites
                    : data.nodes.filter((n) => n.enabled).length) === 1)
              : m.autoPool === 1 && m.activeId === node.id))
        ) {
          if (!stop && m.startup !== "restored")
            set((current) => ({ ...current, poolDelta: undefined }));
          return;
        }
      }
      note(
        t(
          "Смена состояния не подтверждена. Проверьте диагностику.",
          "Change unconfirmed. Check diagnostics.",
        ),
      );
    } catch {
      note(
        t(
          "Команда не подтверждена. Проверьте статус и сохранённый каталог.",
          "Command unconfirmed. Check status and saved catalog.",
        ),
      );
    } finally {
      wait(false);
    }
  }
  const automatic = (metrics?.autoPool ?? 0) > 1;
  const decision = automatic && metrics?.running ? metrics.selection : null;
  const rival = decision?.other?.id ?? decision?.pending;
  const challenger = rival
    ? data.nodes.find((node) => node.id === rival)?.name
    : null;
  const explanation = decision && {
    initial: t("Первый выбор по результатам проверки", "Initial pick after probing"),
    best: t("Лучшая оценка с учётом задержки, потерь и приоритета", "Best score for latency, loss and priority"),
    margin: t("Преимущество ниже порога", "Below switch threshold") + ` · ${decision.threshold}% / 5 ` + t("мс", "ms"),
    hold: t("Действует минимальное время удержания", "Minimum hold time is active"),
    confirm: t("Ждём второй проверки", "Awaiting second check") + " · 1/2",
    score: t("Преимущество подтверждено дважды", "Improvement confirmed twice"),
    failed: t("Предыдущий узел недоступен или нестабилен", "Previous server unavailable or unstable"),
  }[decision.why];
  const selected = data.nodes.find((n) => n.id === data.selected);

  const query = q.trim().toLowerCase();
  const latency = useLatency();
  const label = (s: string) =>
    data.sources.find((x) => x.name === s)?.usage?.title || fallbackLabel(s);
  const [legacy] = usePreference<string[]>("favorites", []);
  const favorites = data.favorites ?? legacy;
  const mode = data.favoriteMode || "all";
  const starred = new Set(favorites);
  const known = new Set(data.nodes.map((n) => n.id));
  const missingStars =
    data.favorites?.filter((id) => !known.has(id)).length ?? 0;
  const enabledFavorites = new Set(
    data.nodes.filter((n) => n.enabled && starred.has(n.id)).map((n) => n.id),
  ).size;
  const updateFavorites = (ids: string[], next = mode) =>
    run("favorites", { ids, mode: next, expected: data.favorites ?? null });

  const [closed, collapse] = usePreference<string[]>("closed", []);
  const [exit, setExit] = useState("");
  useEffect(() => {
    setExit("");
    if (!metrics?.running) return;
    let live = true;
    const load = () =>
      window
        .veyra_exitinfo?.()
        .then((r) => live && setExit(r.ip ? [r.ip, r.loc].join(" · ") : ""))
        .catch(() => live && setExit(""));
    void load();
    const timer = setInterval(load, 120000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [metrics?.running, metrics?.activeId]);
  const [filter, change] = usePreference("filter", {
    region: "",
    transport: "",
    source: "",
    state: "",
    sort: "ms",
  });
  const reset = () => {
    search("");
    change({ region: "", transport: "", source: "", state: "", sort: "ms" });
  };
  const ms = (n: NodeRow) =>
    typeof latency.results[n.id] === "number"
      ? Number(latency.results[n.id])
      : Infinity;
  const visible = data.nodes.filter(
    (n) =>
      n.name.toLowerCase().includes(query) &&
      (!filter.region || n.region === filter.region) &&
      (!filter.transport ||
        n.transport === filter.transport ||
        (n.xhttpMode && filter.transport === "xhttp · " + n.xhttpMode)) &&
      (!filter.source || n.source === filter.source) &&
      (!filter.state ||
        (
          {
            favorite: starred.has(n.id),
            on: n.enabled,
            off: n.eligible && !n.enabled,
            excluded: !n.eligible,
            ok: isFinite(ms(n)),
            fail: latency.results[n.id] === t("Нет ответа", "No reply"),
          } as Record<string, boolean>
        )[filter.state]),
  );
  if (filter.sort === "ms") visible.sort((a, b) => ms(a) - ms(b));
  if (filter.sort === "name")
    visible.sort((a, b) =>
      a.name.localeCompare(b.name, document.documentElement.lang || undefined),
    );
  const groups = [{ name: "@favorites" }, ...data.sources]
    .map((source) => ({
      source,
      rows: visible.filter((n) =>
        starred.has(n.id)
          ? source.name === "@favorites"
          : n.source === source.name,
      ),
    }))
    .filter((g) => g.rows.length);
  const targets = visible.filter((n) => n.enabled).map((n) => n.id);
  const peak = Math.max(1, ...rates);
  const controlsDisabled = busy || !request || metrics?.startup === "checking";
  const lan: Record<string, string> = {
    active: t("включён", "active"),
    expired: t("таймаут", "expired"),
    blocked: t("перехватываемый трафик заблокирован", "intercepted traffic blocked"),
    bypass: t("напрямую до восстановления", "direct until recovery"),
    checking: t("проверка", "checking"),
    unknown: t("нет данных", "unknown"),
  };
  return (
    <div className="shell">
      <div className="brand">
        <a className="skipLink" href="#veyra-workspace">
          {t("Перейти к содержимому", "Skip to content")}
        </a>
        <Brand holiday={holiday} />
        {holiday && <Holidays />}
        <div className="headerControls">
          <button
            aria-pressed={automatic}
            aria-label={t("Автовыбор", "Automatic")}
            disabled={
              busy ||
              !window.veyraApply ||
              !data.outbounds ||
              (automatic && !selected) ||
              (!selected && data.outbounds === 1 && metrics?.autoPool === 1)
            }
            onClick={() => control(false, "auto")}
          >
            {automatic
              ? t("Автовыбор включён", "Auto-select on")
              : t("Включить автовыбор", "Enable auto-select")}
          </button>
          {window.veyraBoot && metrics?.boot != null && (
            <button
              className="boot"
              disabled={busy}
              role="switch"
              aria-checked={metrics.boot}
              aria-label={t("Автозапуск Veyra", "Start Veyra on boot")}
              onClick={async () => {
                const enabled = !metrics.boot;
                wait(true);
                note("");
                try {
                  const result = await window.veyraBoot!(enabled);
                  if (result.conflict) {
                    note(
                      t(
                        "Сначала отключите автозапуск Podkop.",
                        "Disable Podkop on boot first.",
                      ),
                    );
                    return;
                  }
                  if (result.boot !== enabled) throw Error();
                  stats((old) => old && { ...old, boot: enabled });
                } catch {
                  note(
                    t(
                      "Не удалось изменить автозапуск.",
                      "Could not change startup.",
                    ),
                  );
                } finally {
                  wait(false);
                }
              }}
            >
              {t("Автозапуск", "Start on boot")} ·{" "}
              {metrics.boot ? t("Вкл", "On") : t("Выкл", "Off")}
            </button>
          )}
          {page !== 6 && window.veyraApply && (
            <button
              className="power"
              disabled={
                busy || !metrics || metrics.startup === "checking" || (metrics.running ? !window.veyra_stop : !data.outbounds)
              }
              onClick={() => control(!!metrics?.running)}
            >
              <Icon path="M12 2v10 M6 5a9 9 0 1 0 12 0" />
              {!metrics
                ? "…"
                : metrics.running
                  ? t("Выключить Veyra", "Stop Veyra")
                  : t("Включить Veyra", "Start Veyra")}
            </button>
          )}
        </div>
      </div>
      <nav aria-label={t("Разделы Veyra", "Veyra sections")}>
        {[6,0,1,7,2,8,9,10,5,4,11,3].map((i) => (
          <button
            key={i}
            type="button"
            aria-current={page === i ? "page" : undefined}
            aria-pressed={page === i}
            disabled={busy}
            onClick={() => go(i)}
          >
            {tabs[i]}
          </button>
        ))}
      </nav>
      <main ref={workspace} aria-labelledby="veyra-heading" className="workspace" id="veyra-workspace" tabIndex={-1}>
        <div className="tools">
          <h2 id="veyra-heading" aria-live="polite">{tabs[page]}</h2>
          {page === 0 && (
            <label className="search">
              <Icon path={icons.search} />
              <input
                type="search"
                aria-label={t("Поиск сервера", "Find server")}
                placeholder={t("Поиск сервера…", "Find server\u2026")}
                value={q}
                onChange={(e) => search(e.target.value)}
              />
            </label>
          )}
          <button
            title={t("Перечитать каталог", "Reload catalog")}
            aria-label={t("Перечитать каталог", "Reload catalog")}
            disabled={busy || !request}
            onClick={() => run("list")}
          >
            <Icon path={icons.refresh} />
          </button>
          {window.veyraApply && metrics?.running && ![4,5,11].includes(page) && (
            <button
              className="accent"
              disabled={
                busy || metrics.startup === "checking" || !data.outbounds
              }
              onClick={() => control(false)}
            >
              <Icon path={icons.apply} />
              {t("Применить и перезапустить", "Apply and restart")}
            </button>
          )}
        </div>
        {!request && (
          <p>
            {t(
              "Для управления откройте Veyra через LuCI.",
              "Open Veyra in LuCI to manage it.",
            )}
          </p>
        )}
        {msg && <p role="status">{msg}</p>}
        {metrics?.startup === "checking" && (
          <p role="status">
            {t(
              "Проверяем запуск Xray и доступ в интернет. При сбое в течение 45 секунд вернём прежнюю конфигурацию ядра.",
              "Checking Xray and internet access. If startup fails within 45 seconds the previous engine configuration will be restored.",
            )}
          </p>
        )}
        {metrics?.startup === "restored" && [0, 4, 6].includes(page) && (
          <p role="alert">
            {t(
              "Xray вернулся к прежней конфигурации. Изменения каталога сохранены.",
              "Xray reverted to the previous configuration. Catalog changes are saved.",
            )}
          </p>
        )}
        {metrics?.settingsRecovery === "restored" && (
          <p role="status">{t(
            "Настройки UCI возвращены к состоянию до сохранения. Для применения их ко всем службам потребуется перезапуск.",
            "Previous UCI settings restored. Restart to apply them to all services.",
          )}</p>
        )}
        {metrics?.settingsRecovery === "skipped" && (
          <p role="alert">{t(
            "Не удалось безопасно вернуть настройки UCI. Перед перезапуском проверьте настройки.",
            "UCI rollback skipped. Review the current settings before restarting.",
          )}</p>
        )}
        {page === 6 && (
          <Connection metrics={metrics} canStart={!!data.outbounds}
            disabled={controlsDisabled}
            toggle={() => control(!!metrics?.running)}
            server={active && <ServerName node={active} />}
            detail={active && [label(active.source), active.protocol.toUpperCase(), active.transport.toUpperCase()].join(" · ")}
          >
            <div className="connectionActions">
              <fieldset disabled={controlsDisabled}>
                <QuickImport names={feedNames} submit={async (action, args) => {
                  note("");
                  const error = await addSource(action, args);
                  if (!error) note(metrics?.running
                    ? t("Источник добавлен. Примените каталог, чтобы использовать новые серверы.", "Source added. Apply the catalog to use the new servers.")
                    : t("Источник добавлен.", "Source added."));
                  return error;
                }} />
              </fieldset>
              <HolidayButton on={holiday} toggle={() => setHoliday(!holiday)} />
            </div>
          </Connection>
        )}
        <fieldset disabled={controlsDisabled}>
          {page === 0 || page === 6 ? (
            <>
              {page === 0 && <div className="live">
                <div>
                  <small>
                    {t("Текущий сервер Xray", "Current Xray server")}
                  </small>
                  <strong>
                    {!metrics
                      ? "—"
                      : !metrics.running
                        ? t("Отключено", "Offline")
                        : (active?.name ??
                          t(
                            "Узел пока не определён",
                            "Server not identified yet",
                          ))}
                  </strong>
                </div>
                {active && (
                  <span>
                    {label(active.source)} · {active.protocol.toUpperCase()} ·{" "}
                    {active.transport.toUpperCase()}
                  </span>
                )}
              </div>}
              {page === 0 && <div className="selection">
                <span>
                  {!metrics
                    ? t("Проверяем режим…", "Checking mode…")
                    : !metrics.running
                      ? t("Xray остановлен", "Xray stopped")
                      : automatic
                        ? t("Xray выбирает из ", "Xray selects from ") +
                          metrics.autoPool +
                          t(" серверов", " servers")
                        : metrics.autoPool === 1
                          ? selected?.id === metrics.activeId
                            ? t(
                                "Сервер закреплён вручную. Автопереключение отключено.",
                                "Manually pinned. Automatic switching is off.",
                              )
                            : t(
                                "В Xray один сервер. Переключение недоступно.",
                                "Only one server in Xray. Switching unavailable.",
                              )
                          : t("Режим неизвестен", "Unknown mode")}
                </span>
                {explanation && (
                  <span>{explanation}</span>
                )}
                {typeof decision?.score === "number" && (
                  <span>
                    {t("Оценка (меньше лучше)", "Score (lower is better)")} · {decision.score.toFixed(2)}
                    {challenger && decision.other && ` · ${challenger} — ${decision.other.score.toFixed(2)}`}
                  </span>
                )}
              </div>}
              {page === 0 && metrics?.running && (
                <PoolChanges
                  data={data}
                  latency={latency}
                  activeId={metrics.activeId}
                  label={label}
                />
              )}
              {metrics?.reverted && (
                <p role="alert">
                  {t(
                    "Проверка связи не прошла. Xray вернулся к прежним маршрутам. В каталоге остался последний выбор.",
                    "Connectivity check failed. Xray restored the previous routes. The catalog still holds your last selection.",
                  )}
                </p>
              )}
              <section className="overview">
                <div>
                  <small>{t("Статус Xray", "Xray status")}</small>
                  {exit && metrics?.running && (
                    <span>
                      {t("Выход прокси", "Proxy exit")} {exit}
                    </span>
                  )}
                  <b className={metrics?.running ? "running" : ""}>
                    {!metrics
                      ? t("Нет данных", "No data")
                      : metrics.running
                        ? t("Xray запущен", "Xray running")
                        : t("Xray остановлен", "Xray stopped")}
                  </b>
                  {metrics && (
                    <span>
                      {t("Сокеты ·", "Sockets \u00b7")} {metrics.sockets}　LAN ·{" "}
                      {lan[metrics.mode] ||
                        metrics.mode ||
                        t("отключён", "off")}
                    </span>
                  )}
                </div>
                <div>
                  <small>{t("Трафик LAN", "LAN traffic")}</small>
                  <b>
                    {metrics?.bytes != null
                      ? (metrics.bytes / 1048576).toFixed(2) + t(" МиБ", " MiB")
                      : t("Нет данных", "No data")}
                  </b>
                  <span>
                    {metrics?.packets != null
                      ? metrics.packets + t(" пакетов", " packets")
                      : t("Нет счётчика", "No counter")}
                  </span>
                  {rates.length > 1 && (
                    <svg
                      className="trend"
                      viewBox="0 0 200 40"
                      preserveAspectRatio="none"
                      aria-label={t("Скорость трафика LAN", "LAN traffic rate")}
                    >
                      <polyline
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        vectorEffect="non-scaling-stroke"
                        points={rates
                          .map((v, i) =>
                            [
                              (i * 200) / (rates.length - 1),
                              38 - (36 * v) / peak,
                            ].join(","),
                          )
                          .join(" ")}
                      />
                    </svg>
                  )}
                </div>
                <div>
                  <small>{t("Выбор в каталоге", "Catalog selection")}</small>
                  <b>{selected?.name ?? t("Автовыбор", "Automatic")}</b>
                  <span>
                    {data.outbounds} {t("из", "of")} {data.nodes.length} ·{" "}
                    {selected
                      ? t("Закреплён", "Pinned")
                      : data.outbounds > 1
                        ? "leastPing"
                        : data.outbounds
                          ? t("Один узел", "Single server")
                          : t("Нет узлов", "No servers")}
                  </span>
                </div>
              </section>
              {page === 6 ? (
                <Events events={metrics?.events} />
              ) : <>
              {data.missingTransport?.map(id => (
                <div className="checks" key={id}>
                  <span>{t("Сервер пропал из подписки. Его настройки сохранены.", "Server missing from feed. Its connection settings are retained.")} · {id.slice(0,8)}</span>
                  <button type="button" disabled={busy} onClick={() => {
                    if (confirm(t("Если сервер вернётся, он сможет подключаться без заданной цепочки. Сбросить настройки?", "If this server returns, it may connect without its chain. Clear its settings?")))
                      void run("transport", {id, options:{}, missing:true});
                  }}>{t("Сбросить настройки соединения", "Clear connection settings")}</button>
                </div>
              ))}
              {missingStars > 0 && (
                <section className="restoreStars routeFile">
                  <span>
                    <strong>
                      {t("Вне каталога", "Missing favorites")} · {missingStars}
                    </strong>
                    <span>
                      {t(
                        "Поиск по предыдущему снимку сохранит текущие ключи и правила.",
                        "Match against the previous snapshot and keep current keys and rules.",
                      )}
                    </span>
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void run("restore-favorites")}
                  >
                    {t("Восстановить избранное", "Restore favorites")}
                  </button>
                </section>
              )}
              {!data.sources.length && (
                <section>
                  <h2>{t("Первое подключение", "First connection")}</h2>
                  <p>
                    {t(
                      "Добавьте ссылку на подписку или ручной ключ VLESS, Trojan, Shadowsocks, VMess или Hysteria2.",
                      "Add a subscription URL or a VLESS, Trojan, Shadowsocks, VMess or Hysteria2 key.",
                    )}
                  </p>
                  <button className="accent" onClick={() => openFromWorkspace(1)}>
                    {t("Добавить источник", "Add source")}
                  </button>
                </section>
              )}

              {!!data.nodes.length && (
                <>
                  <div className="filters">
                    {(
                      [
                        ["region", t("Все страны", "All countries")],
                        ["transport", t("Транспорт", "Transport")],
                        ["source", t("Источники", "Sources")],
                      ] as const
                    ).map(([key, title]) => (
                      <select
                        key={key}
                        aria-label={title}
                        value={filter[key]}
                        onChange={(e) =>
                          change({ ...filter, [key]: e.target.value })
                        }
                      >
                        <option value="">{title}</option>
                        {[
                          ...new Set(
                            data.nodes
                              .flatMap((n) =>
                                key === "transport" && n.xhttpMode
                                  ? [n.transport, "xhttp · " + n.xhttpMode]
                                  : [n[key]],
                              )
                              .filter(Boolean),
                          ),
                        ]
                          .sort()
                          .map((v) => (
                            <option key={v} value={v}>
                              {key === "source" ? label(v) : v.toUpperCase()}
                            </option>
                          ))}
                      </select>
                    ))}
                    <select
                      aria-label={t("Состояние", "State")}
                      value={filter.state}
                      onChange={(e) =>
                        change({ ...filter, state: e.target.value })
                      }
                    >
                      <option value="">
                        {t("Все состояния", "All states")}
                      </option>
                      <option value="favorite">
                        {t("Избранное", "Favorites")}
                      </option>
                      <option value="on">{t("Включены", "Enabled")}</option>
                      <option value="off">{t("Отключены", "Disabled")}</option>
                      <option value="excluded">
                        {t("Недоступны", "Unavailable")}
                      </option>
                      <option value="ok">{t("Ответили", "Responding")}</option>
                      <option value="fail">
                        {t("Нет ответа", "No reply")}
                      </option>
                    </select>
                    <select
                      aria-label={t("Сортировка", "Sort")}
                      value={filter.sort}
                      onChange={(e) =>
                        change({ ...filter, sort: e.target.value })
                      }
                    >
                      <option value="">
                        {t("По умолчанию", "Original order")}
                      </option>
                      <option value="ms">
                        {t("По задержке", "Lowest latency")}
                      </option>
                      <option value="name">
                        {t("По названию", "By name")}
                      </option>
                    </select>
                    <button onClick={reset}>{t("Сбросить", "Reset")}</button>
                  </div>
                  <div className="checks">
                    <select
                      aria-label={t("Сервис проверки", "Probe service")}
                      value={latency.service}
                      disabled={!!latency.current}
                      onChange={(e) => latency.choose(e.target.value)}
                    >
                      <option value="">{t("Задержка", "Latency")}</option>
                      <option value="youtube">YouTube</option>
                      <option value="discord">Discord</option>
                      <option value="github">GitHub</option>
                      <option value="telegram">Telegram Web</option>
                    </select>
                    <button
                      disabled={
                        !window.veyraProbe ||
                        (!targets.length && !latency.current)
                      }
                      onClick={() =>
                        latency.current
                          ? latency.cancel()
                          : latency.check(targets)
                      }
                    >
                      {latency.current
                        ? t("Остановить", "Stop")
                        : visible.length === data.nodes.length
                          ? t("Проверить все", "Test all")
                          : t("Проверить выборку", "Test filtered")}
                    </button>
                    <span aria-live="polite">
                      {latency.progress ||
                        t("HTTPS через Xray", "HTTPS via Xray")}{" "}
                      · {visible.length} {t("из", "of")} {data.nodes.length}
                    </span>
                  </div>
                  {latency.service && (
                    <small>
                      {t(
                        "HTTP 401 — сервис отвечает и требует входа. 403 — доступ запрещён. Проверка не меняет рейтинг узлов.",
                        "HTTP 401 means reachable, login required. 403 means access denied. Checks do not affect ranking.",
                      )}
                    </small>
                  )}
                </>
              )}
              {(query || data.nodes.length > 0) && !groups.length && (
                <section>
                  {t("Серверы не найдены", "No servers found")}{" "}
                  <button onClick={reset}>
                    {t("Сбросить поиск", "Clear search")}
                  </button>
                </section>
              )}
              {groups.map(({ source, rows }) => (
                <details
                  open={!closed.includes(source.name)}
                  key={source.name}
                  onToggle={(e) => {
                    const open = e.currentTarget.open;
                    collapse((old) =>
                      open
                        ? old.filter((v) => v !== source.name)
                        : old.includes(source.name)
                          ? old
                          : [...old, source.name],
                    );
                  }}
                >
                  <summary>
                    {source.name === "@favorites"
                      ? t("★ Избранные", "★ Favorites")
                      : label(source.name)}{" "}
                    <span>{rows.length}</span>
                  </summary>
                  {rows.map((n) => {
                    const pinned = data.selected === n.id;
                    return (
                      <div
                        className="node"
                        key={n.source + ":" + n.id}
                        data-current={active?.id === n.id}
                        data-eligible={n.eligible}
                      >
                        <div className="name">
                          {active?.id === n.id && (
                            <b
                              className="liveDot"
                              title={t("Текущий сервер", "Current server")}
                            >
                              ●
                            </b>
                          )}
                          <button
                            className="star"
                            aria-label={t("Избранное ", "Favorite ") + n.name}
                            aria-pressed={starred.has(n.id)}
                            onClick={() =>
                              void updateFavorites(
                                starred.has(n.id)
                                  ? favorites.filter((id) => id !== n.id)
                                  : [...favorites, n.id],
                              )
                            }
                          >
                            {starred.has(n.id) ? "★" : "☆"}
                          </button>
                          <ServerName node={n} />
                        </div>
                        <div className="tags">
                          <Stability rows={latency.past[n.id]} />
                          {latency.service && latency.codes[n.id] && (
                            <small>
                              {latency.service} ·{" "}
                              {latency.codes[n.id] === "000"
                                ? t("Нет ответа", "No reply")
                                : latency.codes[n.id] === "error"
                                  ? t("Ошибка", "Error")
                                  : "HTTP " + latency.codes[n.id]}
                            </small>
                          )}
                          <small>{n.protocol}</small>
                          <small>{n.transport}</small>
                          {n.xhttpMode && <small>{n.xhttpMode}</small>}
                          {n.xmux && <small>XMUX</small>}
                          {!!n.options?.mux && <small>Mux × {n.options.mux}</small>}
                          {n.options?.fingerprint && <small>TLS · {n.options.fingerprint}</small>}
                          {n.options?.fragment && <small>{t("Фрагментация TLS", "TLS fragmentation")}</small>}
                          {n.options?.noise && <small>{t("Шум UDP", "UDP noise")}</small>}
                          {n.options?.via && <small>{t("Цепочка", "Chain")}</small>}
                          {((n.enabled && n.capabilities && Object.values(n.capabilities).some(Boolean)) || n.options) && (
                            <button type="button" className="editTransport"
                              aria-label={t("Соединение ", "Connection ") + n.name}
                              onClick={() => {note(""); editNode(n);}}>
                              {t("Изменить", "Edit")}
                            </button>
                          )}
                          {n.reason && (
                            <span>{reasons[n.reason] ?? n.reason}</span>
                          )}
                        </div>
                        <button
                          className="latency"
                          disabled={
                            !window.veyraProbe ||
                            !!latency.current ||
                            !n.enabled
                          }
                          aria-label={t("Проверить ", "Test ") + n.name}
                          title={latency.title(n.id)}
                          onClick={() => latency.check([n.id])}
                        >
                          {latency.current.includes(n.id)
                            ? t("Замер…", "Testing\u2026")
                            : isFinite(ms(n))
                              ? ms(n) + t(" мс", " ms")
                              : (latency.results[n.id] ??
                                (n.enabled ? t("Замерить", "Test") : ""))}
                        </button>
                        <button
                          className="pin"
                          disabled={!n.enabled}
                          aria-pressed={pinned}
                          title={
                            pinned
                              ? t(
                                  "Вернуть автовыбор",
                                  "Restore automatic selection",
                                )
                              : t("Подключить сервер", "Connect server")
                          }
                          aria-label={
                            (pinned
                              ? t("Открепить ", "Unpin ")
                              : t("Закрепить ", "Pin ")) + n.name
                          }
                          onClick={() => control(false, pinned ? "auto" : n)}
                        >
                          <Icon path={icons.pin} />
                          <span>
                            {pinned
                              ? t("Закреплён", "Pinned")
                              : t("Подключить", "Connect")}
                          </span>
                        </button>
                        <input
                          type="checkbox"
                          role="switch"
                          aria-label={n.name}
                          checked={n.enabled}
                          disabled={!n.eligible || data.selected === n.id}
                          onChange={(e) =>
                            run("toggle", {
                              id: n.id,
                              enabled: e.target.checked,
                            })
                          }
                        />
                      </div>
                    );
                  })}
                </details>
              ))}
              </>}
            </>
          ) : page === 1 ? (
            <>
              <Subscriptions
                names={feedNames}
                send={args => addSource("subscribe", args)}
                lock={wait}
                notify={note}
              />
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const f = e.currentTarget;
                  if (await run("add", Object.fromEntries(new FormData(f))))
                    f.reset();
                }}
              >
                <h2>{t("Мои ключи", "My keys")}</h2>
                <ImportQr field="links" />
                <small>
                  {t(
                    "SOCKS5 и HTTP не шифруют канал до прокси. Используйте доверенную сеть.",
                    "SOCKS5 and HTTP do not encrypt the proxy hop. Use a trusted network.",
                  )}
                </small>
                <textarea
                  name="links"
                  aria-label={t("Ключи", "Keys")}
                  required
                  spellCheck={false}
                  placeholder={t(
                    "socks5://, http://, ss://, vmess://, vless://, trojan:// или hy2:// по одному на строку",
                    "socks5://, http://, ss://, vmess://, vless://, trojan:// or hy2://, one per line",
                  )}
                />
                <button>{t("Добавить ключи", "Add keys")}</button>
              </form>
              {data.sources
                .filter((s) => !s.manual)
                .map((s) => (
                  <form
                    key={JSON.stringify(s)}
                    onSubmit={(e) => {
                      e.preventDefault();
                      const f = new FormData(e.currentTarget);
                      void run("policy", {
                        name: s.name,
                        hours: Number(f.get("hours")),
                        countries: split(String(f.get("countries"))),
                        exclude: split(String(f.get("exclude"))),
                      });
                    }}
                  >
                    <h2>
                      {label(s.name)} · {s.count}
                    </h2>
                    <span>
                      {new Date(s.updated * 1000).toLocaleString(
                        document.documentElement.lang || undefined,
                      )}
                    </span>
                    <label>
                      {t("Автообновление", "Auto refresh")}
                      <select
                        disabled={!s.online}
                        name="hours"
                        defaultValue={s.hours}
                      >
                        {[0, 1, 3, 6, 12, 24].map((h) => (
                          <option value={h} key={h}>
                            {h ? h + t(" ч", " h") : t("Вручную", "Manual")}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      {t("Исключить страны", "Exclude countries")}
                      <input
                        name="countries"
                        placeholder="RU, CN"
                        defaultValue={s.countries.join(", ")}
                      />
                    </label>
                    <label>
                      {t("Исключить по названию", "Exclude by name")}
                      <input
                        name="exclude"
                        placeholder={t("LTE, обход", "LTE, bypass")}
                        defaultValue={s.exclude.join(", ")}
                      />
                    </label>
                    <button className="accent">
                      {t("Сохранить правила", "Save rules")}
                    </button>
                    {s.online && (
                      <button
                        type="button"
                        onClick={() => previewSource(s.name)}
                      >
                        {t("Предпросмотр обновления", "Preview refresh")}
                      </button>
                    )}
                    {s.online && (
                      <button type="button" onClick={() => {
                        if (confirm(t("Удалить подписку и её серверы из каталога? Действующие подключения сохранятся до перезапуска.", "Remove this subscription and its servers from the catalog? Running connections remain until restart.")))
                          void run("unsubscribe", {name:s.name, updated:s.updated});
                      }}>{t("Удалить подписку", "Remove subscription")}</button>
                    )}
                    {preview?.name === s.name && (
                      <div className="routeFile">
                        <strong>{preview.summary}</strong>
                        <small>
                          {t(
                            "Без сохранения. Обновление повторно запросит подписку. Смена ключа показана как удаление и добавление.",
                            "Preview only. Refresh downloads again. Key changes appear as removal and addition.",
                          )}
                        </small>
                        <pre>{preview.lines.join("\n")}</pre>
                      </div>
                    )}
                    {s.online && (
                      <button
                        type="button"
                        onClick={() =>
                          run("refresh", {
                            name: s.name,
                            legacy:
                              data.favorites == null && legacy.length
                                ? legacy
                                : undefined,
                          })
                        }
                      >
                        {t("Обновить подписку", "Refresh subscription")}
                      </button>
                    )}
                  </form>
                ))}
            </>
          ) : page === 5 ? (
            <Usage nodes={data.nodes} label={label} />
          ) : page === 4 || page === 11 ? (
            <>
              <div hidden={page === 11}>
              <Inspector
                targetRef={inspectTarget}
                nodes={data.nodes}
                active={active?.name}
                lan={metrics?.mode === "active"}
              />
              <details className="groups">
                <summary>
                  {t("Резервная копия каталога", "Catalog backup")}
                </summary>
                <p>
                  {t(
                    "Одна локальная копия с ключами, подписками и маршрутами. Не включает UCI. Восстановление не перезапускает Xray.",
                    "One local copy with keys, subscriptions and routes. Excludes UCI. Restore leaves Xray running.",
                  )}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    if (
                      confirm(
                        t(
                          "Создать копию вместо предыдущей?",
                          "Replace previous backup?",
                        ),
                      )
                    )
                      void run("backup");
                  }}
                >
                  {t("Создать копию", "Back up")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (
                      confirm(
                        t(
                          "Заменить каталог резервной копией?",
                          "Replace catalog with backup?",
                        ),
                      )
                    )
                      void run("restore-backup");
                  }}
                >
                  {t("Восстановить копию", "Restore backup")}
                </button>
              </details>
              </div>
              <Diagnostics
                logs={page === 11}
                inspectHost={(host) => {
                  const input = inspectTarget.current;
                  if (!input) return;
                  if (input.disabled) return;
                  input.value = host;
                  go(4);
                  requestAnimationFrame(() => {
                    if (!input.isConnected || input.closest("[hidden]")) return;
                    input.scrollIntoView({ block: "center" });
                    input.focus();
                    input.form?.requestSubmit();
                  });
                }}
                past={latency.past}
                nodes={data.nodes}
                running={metrics?.running}
              />
            </>
          ) : page === 3 || page === 10 ? (
            <Settings dnsOnly={page === 10}
              mode={mode}
              count={enabledFavorites}
              changeMode={(next) => void updateFavorites(favorites, next)}
            />
          ) : (
            <>
              <Routes
                section={page === 7 ? "groups" : page === 8 ? "lists" : page === 9 ? "devices" : "routing"}
                showGroups={() => go(7)}
                detected={data.detected}
                refreshDetected={() => void run("list")}
                forgetDetected={(host) => void run("forget-auto", { host })}
                key={JSON.stringify(data.routes)}
                servers={data.nodes.filter(
                  (n) => mode !== "only" || starred.has(n.id),
                )}
                pinned={!!data.selected}
                routes={data.routes}
                running={!!metrics?.running}
                remote={data.remoteLists ?? []}
                fetchList={(args) => {
                  if (
                    confirm(
                      t(
                        "Обновить сохранённый каталог? Несохранённые изменения маршрутов будут сброшены.",
                        "Update saved catalog? Unsaved routing edits will be discarded.",
                      ),
                    )
                  )
                    void run("fetch-list", {
                      ...args,
                      routeVersion: data.routeVersion,
                    });
                }}
                save={(routes, live) =>
                  void run("routes", {
                    routes,
                    live,
                    routeVersion: data.routeVersion,
                  })
                }
              />
            </>
          )}
        </fieldset>
      </main>
      {editing && <Transport node={editing} servers={data.nodes} error={msg} busy={busy}
        close={() => editNode(undefined)}
        save={async options => (await run("transport", {id:editing.id, options, expected:editing.options ?? null})) === true}
      />}
      <div className="undo">
        <span>
          {busy ? t("Проверка…", "Checking\u2026") : ""}
        </span>
        <button
          disabled={busy || !request}
          onClick={() => {
            if (
              confirm(
                t(
                  "Восстановить предыдущий каталог целиком?",
                  "Restore the entire previous catalog?",
                ),
              )
            )
              void run("rollback");
          }}
        >
          <Icon path={icons.undo} />
          {t("Откатить изменение", "Undo change")}
        </button>
      </div>
    </div>
  );
}
createRoot(document.getElementById("veyra")!).render(<App />);
