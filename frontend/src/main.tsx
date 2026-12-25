import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

type NodeRow = {
  id: string;
  name: string;
  source: string;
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
const tabs = ["Серверы", "Источники", "Маршруты"];
const errors: Record<string, string> = {
  "no eligible servers":
    "Оставьте хотя бы один доступный узел. Если закреплён сервер, сначала включите автовыбор.",
  "Xray rejected candidate":
    "Xray отклонил конфигурацию. Изменения не записаны.",
  "Xray unavailable": "Не найден исполняемый файл Xray.",
  "invalid domain": "Укажите домены без протокола и пути.",
  "no backup": "Предыдущей версии пока нет.",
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
          "Каталог сохранён. Чтобы применить его, перезапустите службу Veyra.",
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
  const [metrics, stats] =
    useState<Awaited<ReturnType<NonNullable<Window["veyraMetrics"]>>>>();
  useEffect(() => {
    const load = window.veyraMetrics;
    if (!load) return;
    let cancelled = false;
    async function poll() {
      try {
        const response = await load!();
        if (!cancelled) stats(response);
      } catch {
        if (!cancelled) stats(undefined);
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
  return (
    <div className="shell">
      <header>
        <svg width="36" height="36" viewBox="0 0 36 36" aria-hidden="true">
          <rect width="36" height="36" rx="11" fill="#45e2b1" />
          <path d="M7 9h6l6 12 6-12h5L19 29h-2Z" fill="#08231e" />
        </svg>
        <strong>Veyra</strong>
        <small>XRAY</small>
        <button className="ml-auto" onClick={() => run("list")} disabled={busy}>
          ↻ Перечитать
        </button>
      </header>
      <nav>
        {tabs.map((t, i) => (
          <button key={t} aria-pressed={page === i} onClick={() => go(i)}>
            {t}
          </button>
        ))}
      </nav>
      {window.veyraMetrics && (
        <section>
          <b>
            {metrics
              ? metrics.running
                ? "Xray запущен"
                : "Xray остановлен"
              : "Статус недоступен"}
          </b>
          {metrics && (
            <p>
              Сокеты Xray · {metrics.sockets} · LAN ·{" "}
              {metrics.mode || "отключено"}{" "}
              {metrics.bytes != null && (
                <>
                  {" "}
                  · {(metrics.bytes / 1048576).toFixed(2)} МиБ ·{" "}
                  {metrics.packets} пакетов
                </>
              )}
            </p>
          )}
          <button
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
            Применить каталог
          </button>
        </section>
      )}
      {!request && <p>Для управления откройте Veyra через LuCI.</p>}
      {msg && <p role="status">{msg}</p>}
      <fieldset disabled={busy || !request}>
        {page === 0 ? (
          <>
            <section className="overview">
              <div>
                <small>РЕЖИМ В КАТАЛОГЕ</small>
                <h2>{selected?.name ?? "Автовыбор"}</h2>
                <span>
                  {selected
                    ? "Закреплённый сервер"
                    : "leastPing · интервал 3 мин"}
                </span>
              </div>
              <div>
                <small>В ГРУППЕ</small>
                <h2>{data.outbounds}</h2>
                <span>из {data.nodes.length} записей</span>
              </div>
            </section>
            <div className="tools">
              <input
                type="search"
                aria-label="Поиск сервера"
                placeholder="Поиск по названию"
                value={q}
                onChange={(e) => search(e.target.value)}
              />
              {selected && (
                <button onClick={() => run("select", { id: "auto" })}>
                  Автовыбор
                </button>
              )}
            </div>
            {!data.sources.length && (
              <section>
                <h2>Первое подключение</h2>
                <p>
                  Добавьте ссылку на подписку или ручной ключ VLESS или Trojan.
                </p>
                <button className="accent" onClick={() => go(1)}>
                  Добавить источник
                </button>
              </section>
            )}
            {data.sources.map((s) => (
              <details open key={s.name}>
                <summary>
                  {label(s.name)} · {s.count}
                </summary>
                {data.nodes
                  .filter(
                    (n) =>
                      n.source === s.name &&
                      n.name.toLowerCase().includes(q.toLowerCase()),
                  )
                  .map((n) => (
                    <div className="node" key={n.id}>
                      <div>
                        <b>{n.name}</b>
                        <span>
                          {n.protocol} · {n.transport.toUpperCase()}{" "}
                          {n.reason === "excluded" ? "· Исключён" : n.reason}
                        </span>
                      </div>
                      <button
                        disabled={!n.enabled}
                        aria-pressed={data.selected === n.id}
                        onClick={() => run("select", { id: n.id })}
                      >
                        {data.selected === n.id ? "Выбран" : "Выбрать"}
                      </button>
                      <input
                        type="checkbox"
                        role="switch"
                        aria-label={n.name}
                        checked={n.enabled}
                        disabled={!n.eligible || data.selected === n.id}
                        onChange={(e) =>
                          run("toggle", { id: n.id, enabled: e.target.checked })
                        }
                      />
                    </div>
                  ))}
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
                  <span>{new Date(s.updated * 1000).toLocaleString("ru")}</span>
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
        <footer>
          <span>{busy ? "Проверка…" : "Veyra · alpha 1"}</span>
          <button
            onClick={() => {
              if (confirm("Восстановить предыдущий каталог целиком?"))
                void run("rollback");
            }}
          >
            Откатить изменение
          </button>
        </footer>
      </fieldset>
    </div>
  );
}
createRoot(document.getElementById("veyra")!).render(<App />);
