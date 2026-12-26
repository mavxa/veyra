import {read,save} from "./history";
import { Settings } from "./Settings";
import { useLatency } from "./useLatency";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

type NodeRow = {
  id: string;
  name: string;
  source: string;
  region: string;
  protocol: string;
  transport: string;
  enabled: boolean;
  eligible: boolean;
  reason?: string;
};
type Source = {
  name: string;
  count: number;
  manual: boolean;
  online: boolean;
  hours: number;
  countries: string[];
  exclude: string[];
  updated: number;
};
type State = {
  nodes: NodeRow[];
  sources: Source[];
  selected: string | null;
  outbounds: number;
  routes: { block: string[]; direct: string[] };
  error?: string;
};
declare global {
  interface Window {
    veyraMetrics?: () => Promise<{
      running: boolean;
      mode: string;
      sockets: number;
      bytes: number | null;
      packets: number | null;
    }>;
    veyraApply?: () => Promise<{ started: boolean }>;
    veyraRequest?: (action: string, args: object) => Promise<State>;
  }
}
const request = window.veyraRequest;
const split = (s: string) =>
  s
    .split(/[,\n]/)
    .map((v) => v.trim())
    .filter(Boolean);
const label = (s: string) => (s === "@manual" ? "Мои ключи" : s);
const tabs = ["Серверы", "Источники", "Маршруты", "Настройки"];
const errors: Record<string, string> = {
  "no eligible servers":
    "Оставьте хотя бы один доступный узел. Если закреплён сервер, сначала включите автовыбор.",
  "Xray rejected candidate":
    "Xray отклонил конфигурацию. Изменения не записаны.",
  "Xray unavailable": "Не найден исполняемый файл Xray.",
  "invalid domain": "Укажите домены без протокола и пути.",
  "no backup": "Предыдущей версии пока нет.",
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
  excluded: "Исключён правилами",
  chain: "Нужна цепочка",
  "unsupported options": "Параметры не поддерживаются",
};
function App() {
  const [data, set] = useState<State>({
    nodes: [],
    sources: [],
    selected: null,
    outbounds: 0,
    routes: { block: [], direct: [] },
  });
  const [page, go] = useState(0),
    [q, search] = useState(""),
    [busy, wait] = useState(false),
    [msg, note] = useState("");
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
      set(result);
      if (action !== "list")
        note(
          "Каталог сохранён. Нажмите «Применить каталог», чтобы перезапустить Veyra.",
        );
      return true;
    } catch {
      note("Нет ответа от LuCI. Перечитайте каталог перед повтором.");
      return false;
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    void run("list");
  }, []);
  const [rates, setRates] = useState<number[]>(()=>read<{rates:number[]}>("traffic")?.rates??[]);
  const [metrics, stats] =
    useState<Awaited<ReturnType<NonNullable<Window["veyraMetrics"]>>>>();
  useEffect(() => {
    const load = window.veyraMetrics;
    if (!load) return;
    let previous=read<{bytes:number;time:number;rates:number[]}>("traffic");
    let cancelled = false;
    async function poll() {
      try {
        const response = await load!();
        if (cancelled) return;
        stats(response);
        const { bytes } = response,
          time = Date.now();
        if(bytes==null)return
        const elapsed=previous?time-previous.time:0
        if(previous&&bytes>=previous.bytes&&elapsed>=1000&&elapsed<=30000){
          const rate=(bytes-previous.bytes)*1000/elapsed
          previous={bytes,time,rates:[...previous.rates.slice(-29),rate]}
        }else if(!previous||bytes<previous.bytes)previous={bytes,time,rates:[]}
        else previous={bytes,time,rates:previous.rates}
        save("traffic",previous)
        setRates(previous.rates)
      } catch {
        if (!cancelled) {
          stats(undefined);

        }
      }
    }
    void poll();
    const timer = setInterval(() => {
      if (!document.hidden) void poll();
    }, 10000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);
  const selected = data.nodes.find((n) => n.id === data.selected);
  const https =
    location.protocol === "https:" || location.hostname === "127.0.0.1";

  const query = q.trim().toLowerCase();
  const latency = useLatency();
  const [filter, change] = useState({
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
      (!filter.transport || n.transport === filter.transport) &&
      (!filter.source || n.source === filter.source) &&
      (!filter.state ||
        (
          {
            on: n.enabled,
            off: n.eligible && !n.enabled,
            excluded: !n.eligible,
            ok: isFinite(ms(n)),
            fail: latency.results[n.id] === "Нет ответа",
          } as Record<string, boolean>
        )[filter.state]),
  );
  if (filter.sort === "ms") visible.sort((a, b) => ms(a) - ms(b));
  if (filter.sort === "name")
    visible.sort((a, b) => a.name.localeCompare(b.name, "ru"));
  const groups = data.sources
    .map((source) => ({
      source,
      rows: visible.filter((n) => n.source === source.name),
    }))
    .filter((g) => g.rows.length);
  const targets = visible
    .filter((n) => n.enabled && (!selected || selected.id === n.id))
    .map((n) => n.id);
  const peak = Math.max(1, ...rates);
  const lan: Record<string, string> = {
    active: "включён",
    expired: "таймаут",
    checking: "проверка",
    unknown: "нет данных",
  };
  return (
    <div className="shell">
      <div className="brand">
        <svg width="36" height="36" viewBox="0 0 36 36" aria-hidden="true">
          <rect width="36" height="36" rx="11" fill="var(--accent)" />
          <path d="M7 9h6l6 12 6-12h5L19 29h-2Z" fill="var(--bg)" />
        </svg>
        <strong>Veyra</strong>
      </div>
      <nav aria-label="Разделы Veyra">
        {tabs.map((t, i) => (
          <button key={t} aria-pressed={page === i} onClick={() => go(i)}>
            {t}
          </button>
        ))}
      </nav>
      <div className="workspace">
        <div className="tools">
          <h2>{tabs[page]}</h2>
          {page === 0 && (
            <label className="search">
              <Icon path={icons.search} />
              <input
                type="search"
                aria-label="Поиск сервера"
                placeholder="Поиск сервера…"
                value={q}
                onChange={(e) => search(e.target.value)}
              />
            </label>
          )}
          <button
            title="Перечитать каталог"
            aria-label="Перечитать каталог"
            disabled={busy || !request}
            onClick={() => run("list")}
          >
            <Icon path={icons.refresh} />
          </button>
          {window.veyraApply && (
            <button
              className="accent"
              disabled={busy || !data.outbounds}
              onClick={async () => {
                if (
                  !confirm(
                    "Запустить или перезапустить Veyra? Текущие соединения прервутся.",
                  )
                )
                  return;
                wait(true);
                try {
                  const result = await window.veyraApply!();
                  note(
                    result.started
                      ? "Запуск запрошен. Проверьте статус Xray."
                      : "Не удалось запустить Veyra.",
                  );
                } catch {
                  note("Нет ответа службы.");
                } finally {
                  wait(false);
                }
              }}
            >
              <Icon path={icons.apply} />
              Применить каталог
            </button>
          )}
        </div>
        {!request && <p>Для управления откройте Veyra через LuCI.</p>}
        {msg && <p role="status">{msg}</p>}
        <fieldset disabled={busy || !request}>
          {page === 0 ? (
            <>
              <section className="overview">
                <div>
                  <small>Статус Xray</small>
                  <b className={metrics?.running ? "running" : ""}>
                    {!metrics
                      ? "Нет данных"
                      : metrics.running
                        ? "Xray запущен"
                        : "Xray остановлен"}
                  </b>
                  {metrics && (
                    <span>
                      Сокеты · {metrics.sockets}　LAN ·{" "}
                      {lan[metrics.mode] || metrics.mode || "отключён"}
                    </span>
                  )}
                </div>
                <div>
                  <small>Трафик LAN</small>
                  <b>
                    {metrics?.bytes != null
                      ? (metrics.bytes / 1048576).toFixed(2) + " МиБ"
                      : "Нет данных"}
                  </b>
                  <span>
                    {metrics?.packets != null
                      ? metrics.packets + " пакетов"
                      : "Нет счётчика"}
                  </span>
                  {rates.length > 1 && (
                    <svg
                      className="trend"
                      viewBox="0 0 200 40"
                      preserveAspectRatio="none"
                      aria-label="Скорость трафика LAN"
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
                  <small>Выбор в каталоге</small>
                  <b>{selected?.name ?? "Автовыбор"}</b>
                  <span>
                    {data.outbounds} из {data.nodes.length} ·{" "}
                    {selected
                      ? "Закреплён"
                      : data.outbounds > 1
                        ? "leastPing"
                        : data.outbounds
                          ? "Один узел"
                          : "Нет узлов"}
                  </span>
                  {selected && (
                    <button onClick={() => run("select", { id: "auto" })}>
                      Автовыбор
                    </button>
                  )}
                </div>
              </section>
              {!data.sources.length && (
                <section>
                  <h2>Первое подключение</h2>
                  <p>
                    Добавьте ссылку на подписку или ручной ключ VLESS или
                    Trojan.
                  </p>
                  <button className="accent" onClick={() => go(1)}>
                    Добавить источник
                  </button>
                </section>
              )}

              {!!data.nodes.length && (
                <>
                  <div className="filters">
                    {(
                      [
                        ["region", "Все страны"],
                        ["transport", "Транспорт"],
                        ["source", "Источники"],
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
                            data.nodes.map((n) => n[key]).filter(Boolean),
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
                      aria-label="Состояние"
                      value={filter.state}
                      onChange={(e) =>
                        change({ ...filter, state: e.target.value })
                      }
                    >
                      <option value="">Все состояния</option>
                      <option value="on">Включены</option>
                      <option value="off">Отключены</option>
                      <option value="excluded">Недоступны</option>
                      <option value="ok">Ответили</option>
                      <option value="fail">Нет ответа</option>
                    </select>
                    <select
                      aria-label="Сортировка"
                      value={filter.sort}
                      onChange={(e) =>
                        change({ ...filter, sort: e.target.value })
                      }
                    >
                      <option value="">По умолчанию</option>
                      <option value="ms">По задержке</option>
                      <option value="name">По названию</option>
                    </select>
                    <button onClick={reset}>Сбросить</button>
                  </div>
                  <div className="checks">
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
                        ? "Остановить"
                        : visible.length === data.nodes.length
                          ? "Проверить все"
                          : "Проверить выборку"}
                    </button>
                    <span aria-live="polite">
                      {latency.progress || "HTTPS через Xray"} ·{" "}
                      {visible.length} из {data.nodes.length}
                    </span>
                  </div>
                </>
              )}
              {(query || data.nodes.length > 0) && !groups.length && (
                <section>
                  Серверы не найдены{" "}
                  <button onClick={reset}>Сбросить поиск</button>
                </section>
              )}
              {groups.map(({ source, rows }) => (
                <details open key={source.name}>
                  <summary>
                    {label(source.name)} <span>{rows.length}</span>
                  </summary>
                  {rows.map((n) => {
                    const pinned = data.selected === n.id;
                    const flag = /^[A-Z]{2}$/.test(n.region)
                      ? String.fromCodePoint(
                          ...[...n.region].map((c) => 127397 + c.charCodeAt(0)),
                        )
                      : "";
                    return (
                      <div
                        className="node"
                        key={n.id}
                        data-eligible={n.eligible}
                      >
                        <div className="name">
                          {flag && <i aria-hidden="true">{flag}</i>}
                          <b>
                            {(flag &&
                              n.name.startsWith(flag) &&
                              n.name.slice(flag.length).trim()) ||
                              n.name}
                          </b>
                        </div>
                        <div className="tags">
                          <small>{n.protocol}</small>
                          <small>{n.transport}</small>
                          {n.reason && (
                            <span>{reasons[n.reason] ?? n.reason}</span>
                          )}
                        </div>
                        <button
                          className="latency"
                          disabled={
                            !window.veyraProbe ||
                            !!latency.current ||
                            !n.enabled ||
                            (!!selected && !pinned)
                          }
                          aria-label={"Проверить " + n.name}
                          title={latency.title(n.id)}
                          onClick={() => latency.check([n.id])}
                        >
                          {latency.current === n.id
                            ? "Замер…"
                            : isFinite(ms(n))
                              ? ms(n) + " мс"
                              : (latency.results[n.id] ??
                                (n.enabled && (!selected || pinned)
                                  ? "Замерить"
                                  : ""))}
                        </button>
                        <button
                          className="pin"
                          disabled={!n.enabled}
                          aria-pressed={pinned}
                          title={
                            pinned ? "Вернуть автовыбор" : "Закрепить сервер"
                          }
                          aria-label={
                            (pinned ? "Открепить " : "Закрепить ") + n.name
                          }
                          onClick={() =>
                            run("select", { id: pinned ? "auto" : n.id })
                          }
                        >
                          <Icon path={icons.pin} />
                          <span>{pinned ? "Выбран" : "Выбрать"}</span>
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
            </>
          ) : page === 1 ? (
            <>
              {https ? (
                <>
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const f = e.currentTarget;
                      if (
                        await run(
                          "subscribe",
                          Object.fromEntries(new FormData(f)),
                        )
                      )
                        f.reset();
                    }}
                  >
                    <h2>Подписка</h2>
                    <input
                      name="name"
                      required
                      maxLength={64}
                      placeholder="Название"
                      aria-label="Название"
                    />
                    <input
                      required
                      name="url"
                      type="password"
                      autoComplete="off"
                      placeholder="https://…"
                      aria-label="Ссылка на подписку"
                    />
                    <input
                      name="device"
                      type="password"
                      autoComplete="off"
                      placeholder="HWID · UUID, если нужен"
                      aria-label="HWID для провайдера"
                    />
                    <button className="accent">Добавить подписку</button>
                  </form>
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const f = e.currentTarget;
                      if (await run("add", Object.fromEntries(new FormData(f))))
                        f.reset();
                    }}
                  >
                    <h2>Мои ключи</h2>
                    <textarea
                      name="links"
                      aria-label="Ключи"
                      required
                      spellCheck={false}
                      placeholder="vless:// или trojan:// по одному на строку"
                    />
                    <button>Добавить ключи</button>
                  </form>
                </>
              ) : (
                <p>Ввод ключей и подписок доступен через HTTPS.</p>
              )}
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
                      {s.name} · {s.count}
                    </h2>
                    <span>
                      {new Date(s.updated * 1000).toLocaleString(document.documentElement.lang||undefined)}
                    </span>
                    <label>
                      Автообновление
                      <select
                        disabled={!s.online}
                        name="hours"
                        defaultValue={s.hours}
                      >
                        {[0, 1, 3, 6, 12, 24].map((h) => (
                          <option value={h} key={h}>
                            {h ? h + " ч" : "Вручную"}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Исключить страны
                      <input
                        name="countries"
                        placeholder="RU, CN"
                        defaultValue={s.countries.join(", ")}
                      />
                    </label>
                    <label>
                      Исключить по названию
                      <input
                        name="exclude"
                        placeholder="LTE, обход"
                        defaultValue={s.exclude.join(", ")}
                      />
                    </label>
                    <button className="accent">Сохранить правила</button>
                    {s.online && (
                      <button
                        type="button"
                        onClick={() => run("refresh", { name: s.name })}
                      >
                        Обновить подписку
                      </button>
                    )}
                  </form>
                ))}
            </>
          ) : page === 3 ? (
            <Settings />
          ) : (
            <form
              key={JSON.stringify(data.routes)}
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                void run("routes", {
                  routes: {
                    direct: split(String(f.get("direct"))),
                    block: split(String(f.get("block"))),
                  },
                });
              }}
            >
              <h2>Доменные правила</h2>
              <p>
                Только для запросов через SOCKS на 127.0.0.1:10808. Блокировка
                имеет приоритет. Остальные домены идут через прокси.
              </p>
              {(["block", "direct"] as const).map((key) => (
                <label key={key}>
                  {key === "block" ? "Блокировать" : "Напрямую"}
                  <textarea
                    name={key}
                    placeholder="example.org"
                    defaultValue={data.routes[key].join("\n")}
                  />
                </label>
              ))}
              <button className="accent">Сохранить маршруты</button>
            </form>
          )}
        </fieldset>
      </div>
      <div className="undo">
        <span>{busy ? "Проверка…" : "Veyra · alpha 1"}</span>
        <button
          disabled={busy || !request}
          onClick={() => {
            if (confirm("Восстановить предыдущий каталог целиком?"))
              void run("rollback");
          }}
        >
          <Icon path={icons.undo} />
          Откатить изменение
        </button>
      </div>
    </div>
  );
}
createRoot(document.getElementById("veyra")!).render(<App />);
