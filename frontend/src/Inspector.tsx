import { useState, useEffect, useRef } from "react";
import { t } from "./lang";
type Match = {
  geoUnknown?: boolean;
  rule: number;
  kind: string;
  value: string;
  tag: string;
  group?: string;
  shadowed?: Match[];
  strategy?: string;
  resolved?: string;
  reserve?: boolean;
  candidates?: string[];
  count?: number;
};
type Address = { name: string; ttl: number; saved: Match; active?: Match };
const resolvers: Record<string, string> = {
  router: t("DNS роутера", "Router DNS"),
  adguard: "AdGuard Home",
  local: "Veyra · 127.0.0.1:10553",
  "cloudflare-doh": "Cloudflare · DoH",
  "cloudflare-dot": "Cloudflare · DoT",
  "google-doh": "Google · DoH",
  "google-dot": "Google · DoT",
};
export type Inspection = {
  reset?: boolean;
  observed?: {
    reserve?: boolean;
    id: number;
    age: number;
    network: string;
    port: number;
    tag: string;
    egress?: string | null;
    resetToken?: string | null;
  }[];
  dnsError?: string;
  dnsMs?: number;
  addresses?: Address[];
  addressCount?: number;
  aliases?: { name: string; saved: Match; active?: Match }[] | null;
  comparison?: { direct: string; proxy: string };
  active?: Match;
  saved?: Match;
};
function ResolverHealth({ disabled }: { disabled: boolean }) {
  const [checks, setChecks] = useState<Record<string, string>>({});
  const [running, setRunning] = useState(false);
  const stop = useRef(false);
  useEffect(() => () => { stop.current = true; }, []);
  async function run() {
    setChecks({});
    setRunning(true);
    stop.current = false;
    for (const id of Object.keys(resolvers)) {
      if (stop.current) break;
      let status: string;
      try {
        const result = await window.veyraRequest!("inspect", {
          target: "example.org", dns: true, resolver: id,
        });
        status = result.dnsError ?? (result.addressCount === 0
          ? t("Нет A-записей", "No A records")
          : typeof result.dnsMs === "number"
            ? result.dnsMs + t(" мс", " ms")
            : t("Нет ответа", "No reply"));
      } catch {
        status = t("Ошибка RPC", "RPC error");
      }
      if (!stop.current) setChecks((old) => ({ ...old, [id]: status }));
    }
    setRunning(false);
  }
  return (
    <details className="resolverHealth">
      <summary>{t("Доступность DNS-серверов", "DNS resolver health")}</summary>
      <p>{t(
        "Проверка example.org через роутер, AdGuard Home и локальный DNS Veyra (если включён), затем напрямую через Cloudflare и Google по DoH и DoT. Домен из поля выше не отправляется.",
        "Checks example.org via the router, AdGuard Home and local Veyra DNS (if enabled), then directly via Cloudflare and Google over DoH and DoT. The domain entered above stays out of this test.",
      )}</p>
      <button type="button" disabled={disabled && !running}
        onClick={() => { if (running) stop.current = true; else void run(); }}>
        {running ? t("Остановить проверку", "Stop checks") : t("Проверить DNS-серверы", "Test resolvers")}
      </button>
      <div aria-live="polite">
        {Object.entries(checks).map(([id, status]) => (
          <div key={id}>{resolvers[id]} · {status}</div>
        ))}
      </div>
    </details>
  );
}

export function Inspector({
  targetRef,
  nodes,
  active,
  lan,
}: {
  targetRef: React.Ref<HTMLInputElement>;
  nodes: { id: string; name: string }[];
  active?: string;
  lan: boolean;
}) {
  const [result, set] = useState<Inspection | null>(),
    [busy, wait] = useState(false);
  const [notice, notify] = useState("");
  async function resetFlow(id: number, token: string) {
    if (!window.confirm(t(
      `Прервать TCP-соединение #${id}? Передача данных по нему остановится.`,
      `Reset TCP connection #${id}? Transfers on this connection will stop.`,
    ))) return;
    wait(true);
    let reset = false;
    try {
      const response = await window.veyraRequest!("reset-flow", { token, confirm: true });
      reset = response.reset === true;
    } catch {
      // A lost response does not establish whether the kernel accepted the reset.
    } finally {
      set((current) => current && ({
        ...current,
        observed: current.observed?.map((event) =>
          event.resetToken === token ? { ...event, resetToken: null } : event,
        ),
      }));
      notify(reset
        ? t(`Соединение #${id} прервано.`, `Connection #${id} reset.`)
        : t("Сброс не подтверждён. Проверьте маршрут ещё раз. Сеанс мог завершиться, или ядро не поддерживает сброс.", "Reset unconfirmed. Check the route again. The session may have ended or the kernel may lack reset support."));
      wait(false);
    }
  }
  const [answers, remember] = useState<
    { host: string; ip: string; until: number }[]
  >([]);
  // Only numeric summaries live in this inspector. Never retain the RPC response in history.
  const [history, record] = useState<
    | { at: number; ms: number; ok: boolean; ips?: number; aliases: number }[]
    | null
  >(null);
  const [resolver, choose] = useState("router");
  const [checked, source] = useState("router");
  const [queried, mark] = useState("");
  useEffect(() => {
    if (!answers.length) return;
    const expiry = Math.min(...answers.map((a) => a.until));
    const timer = setTimeout(
      () => remember((current) => current.filter((a) => a.until > Date.now())),
      Math.min(2147483647, Math.max(0, expiry - Date.now())),
    );
    return () => clearTimeout(timer);
  }, [answers]);
  const endpoint = (tag: string) => {
    if (tag === "direct") return t("Напрямую", "Direct");
    if (tag === "block") return t("Блокировка", "Blocked");
    if (tag.startsWith("iface-")) return t("Интерфейс", "Interface") + " · " + tag.slice(6);
    return nodes.find((n) => "node-" + n.id === tag)?.name ?? t("Вне каталога", "Outside catalog");
  };
  const describe = (m: Match, live: boolean) => {
    const tag = m.resolved ?? m.tag;
    const pool = m.candidates?.map(
      (id) =>
        nodes.find((n) => n.id === id)?.name ??
        t("Вне каталога", "Outside catalog"),
    );
    let via = t("Прокси", "Proxy");
    if (tag === "auto")
      via = t("Автовыбор", "Automatic") + (live && active ? " · " + active : "");
    else if (tag === "direct" || tag === "block" || tag.startsWith("iface-") || tag.startsWith("node-"))
      via = endpoint(tag);
    else if (pool?.length) {
      const extra = (m.count ?? 0) - pool.length;
      via = pool.join(", ") + (extra > 0 ? " +" + extra : "");
    } else if (m.strategy === "roundRobin")
      via = t(
        "По кругу · выбор для каждого соединения",
        "Round robin · per connection",
      );
    else if (m.strategy === "random")
      via = t(
        "Случайный выбор для каждого соединения",
        "Random per connection",
      );
    else if (m.strategy)
      via = t("Выбор Xray недоступен", "Xray selection unavailable");
    return (
      <span>
        #{m.rule} · {m.value || t("По умолчанию", "Default")} →{" "}
        {m.group && m.group + " · "}
        {m.reserve && t("Резерв · ", "Reserve · ")}
        {pool?.length ? t("Кандидаты Xray · ", "Xray candidates · ") : ""}
        {via}
      </span>
    );
  };
  const decision = (match: Match, live: boolean) => (
    <>
      {match.geoUnknown ? (
        <small>
          {t(
            "Маршрут зависит от базы GeoIP или GeoSite. Симулятор не проверяет её содержимое.",
            "Result depends on GeoIP or GeoSite. The inspector does not expand database entries.",
          )}
        </small>
      ) : (
        describe(match, live)
      )}
      {!!match.shadowed?.length && (
        <details>
          <summary>
            {t("Перекрытые правила", "Shadowed rules")} ·{" "}
            {match.shadowed.length}
          </summary>
          {match.shadowed.map((rule) => (
            <div key={rule.rule}>{describe(rule, false)}</div>
          ))}
        </details>
      )}
    </>
  );
  return (
    <form
      className="inspector"
      onChange={() => set(undefined)}
      onSubmit={async (e) => {
        e.preventDefault();
        notify("");
        const args = Object.fromEntries(new FormData(e.currentTarget));
        const mode = (e.nativeEvent as SubmitEvent).submitter?.getAttribute(
          "value",
        );
        const compare = mode === "compare";
        if (mode === "dns") source(resolver);
        choose("router");
        set(undefined);
        wait(true);
        const started = Date.now();
        const log = (response?: Inspection) => {
          if (mode !== "dns" || history === null) return;
          const at = Date.now();
          record(
            [
              {
                at,
                ms: Math.max(0, at - started),
                ok: Array.isArray(response?.aliases),
                ips: response?.addressCount,
                aliases: response?.aliases?.length ?? 0,
              },
              ...history,
            ].slice(0, 50),
          );
        };
        try {
          const r = await window.veyraRequest!(
            compare ? "compare" : "inspect",
            compare
              ? { target: args.target }
              : {
                  ...args,
                  dns: mode === "dns",
                  resolver: mode === "dns" ? resolver : undefined,
                },
          );
          if (mode === "dns") {
            const host = String(args.target)
              .trim()
              .toLowerCase()
              .replace(/\.$/, "");
            mark(host);
            const fresh = (r.addresses ?? []).map((a) => ({
              host,
              ip: a.name,
              until: started + a.ttl * 1000,
            }));
            remember((old) =>
              [...old.filter((a) => a.host !== host), ...fresh]
                .filter((a) => a.until > Date.now())
                .slice(-256),
            );
          }
          log(r);
          set(r.saved || r.comparison ? r : null);
        } catch {
          log();
          set(null);
        } finally {
          wait(false);
        }
      }}
    >
      <h3>{t("Проверка маршрута", "Route inspector")}</h3>
      <small>
        {t(
          "Расчёт по правилам Xray без DNS и сетевого запроса. Для домена и IP проверьте оба значения отдельно.",
          "Xray rule simulation without DNS or network requests. Check the hostname and IP separately.",
        )}
      </small>
      <input
        required
        disabled={busy}
        ref={targetRef}
        name="target"
        onChange={() => choose("router")}
        aria-label={t("Домен или IP", "Domain or IP")}
        placeholder="example.org"
      />
      <input
        disabled={busy}
        name="device"
        aria-label={t("IP устройства", "Device IP")}
        placeholder={t("IP устройства · необязательно", "Device IP · optional")}
      />
      <button disabled={busy} className="accent">
        {t("Проверить маршрут", "Check route")}
      </button>
      <select
        aria-label={t("DNS для проверки", "Test resolver")}
        disabled={busy}
        value={resolver}
        onChange={(e) => choose(e.target.value)}
      >
        {Object.entries(resolvers).map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
      {resolver !== "router" && (
        <small role="status">
          {t(
            "Домен будет отправлен выбранному сервису напрямую, минуя DNS роутера. Выбор действует один раз.",
            "The selected provider receives this hostname directly, bypassing router DNS for this check only.",
          )}
        </small>
      )}
      <button value="dns" disabled={busy}>
        {t("Проверить с DNS", "Check with DNS")}
      </button>
      <small>
        {t(
          "Для DoH, DoT, IP и TTL нужен bind-dig. Проверка не меняет DNS сети.",
          "DoH, DoT, IP and TTL require bind-dig. Checks leave network DNS unchanged.",
        )}
      </small>
      <ResolverHealth disabled={busy} />
      <details className="dnsHistory">
        <summary>
          {t("История проверок DNS", "DNS check history")} ·{" "}
          {history === null ? t("выкл.", "off") : history.length + "/50"}
        </summary>
        <p>
          {t(
            "Только ручные проверки с DNS. Время включает обработку запроса в Veyra. Без имён и IP. Отключение или выход из диагностики очищает историю.",
            "Only manual DNS checks. Duration includes Veyra processing. No names or IPs. Disabling history or leaving diagnostics clears it.",
          )}
        </p>
        <button
          type="button"
          disabled={busy}
          onClick={() => record(history === null ? [] : null)}
        >
          {history === null
            ? t("Включить историю", "Enable history")
            : t("Выключить и очистить", "Disable and clear")}
        </button>
        {history !== null && history.length > 0 && (
          <ol>
            {history.map((item, i) => (
              <li key={i}>
                {new Date(item.at).toLocaleTimeString()} · {item.ms}
                {t(" мс", " ms")} ·{" "}
                {item.ok
                  ? "A: " + (item.ips ?? "—") + " · CNAME: " + item.aliases
                  : t("Ошибка проверки", "Check failed")}
              </li>
            ))}
          </ol>
        )}
      </details>
      <details>
        <summary>
          {t("Сравнить доступность HTTPS", "Compare HTTPS reachability")}
        </summary>
        <p>
          {t(
            "Только публичный домен. Роутер проверит заголовки (для OmniAI, Devin и Octavius — также начало страницы) напрямую и через локальный SOCKS Xray без cookies, даже если на устройстве действует другое правило. Адрес устройства не используется. Ответ 403 сам по себе не доказывает блокировку.",
            "Public hostname only. The router checks headers (also a page preview for OmniAI, Devin and Octavius) directly and via local Xray SOCKS without cookies, regardless of device rules. HTTP 403 alone does not prove a block.",
          )}
        </p>
        <button value="compare" disabled={busy}>
          {t("Сравнить HTTPS", "Compare HTTPS")}
        </button>
        {result?.comparison && (
          <output>
            <b>{t("Напрямую", "Direct")}</b>
            {result.comparison.direct}
            <b>Xray SOCKS</b>
            {result.comparison.proxy}
            {result.comparison.direct === "HTTP 403" && result.comparison.proxy === "HTTP 403" && (
              <small>{t(
                "Оба маршрута получили отказ (403). Auto Detect не добавляет правило, потому что текущий прокси тоже не прошёл проверку. Запрос выполнен без входа в аккаунт.",
                "Both routes returned 403. Auto Detect skips the rule because the current proxy also failed. Checks ran without signing in.",
              )}</small>
            )}
          </output>
        )}
      </details>
      {result === null && (
        <p role="alert">
          {t(
            "Проверьте адрес и доступность службы.",
            "Check the address and service status.",
          )}
        </p>
      )}
      {result?.saved && (
        <output>
          <b>{t("Сохранено", "Saved")}</b>
          {decision(result.saved, false)}
          <b>{t("Запущено", "Running")}</b>
          {result.active ? decision(result.active, true) : "—"}
          {result.observed && (
            <>
              <b>{t("Решения Xray за минуту", "Xray decisions in the last minute")}</b>
              <small>
                {t(
                  "До 8 совпадений. Укажите IP устройства, чтобы видеть только его соединения. Выбор выхода не подтверждает доставку.",
                  "Up to 8 matches. Enter a device IP to filter connections. A chosen outbound does not confirm delivery.",
                )}
              </small>
              {!result.observed.length && t("Совпадений нет", "No matches")}
              {result.observed.map((event, index) => (
                <span key={index}>
                  #{event.id} · {event.age}{t(" с назад", "s ago")} · {event.network}/{event.port} → {event.reserve && t("Резерв · ", "Reserve · ")}{endpoint(event.tag)}
                  {event.tag !== "block" && (
                    <small>
                      {event.egress
                        ? (event.tag.startsWith("node-")
                            ? t("TCP SYN туннеля · ", "Tunnel TCP SYN · ")
                            : t("Интерфейс TCP SYN · ", "TCP SYN interface · ")) + event.egress
                        : t("Интерфейс не подтверждён", "Interface unconfirmed")}
                    </small>
                  )}
                  {event.resetToken && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => resetFlow(event.id, event.resetToken!)}
                    >
                      {t("Прервать TCP", "Reset TCP")} #{event.id}
                    </button>
                  )}
                </span>
              ))}
              {notice && <span role="status">{notice}</span>}
            </>
          )}
          {result.aliases !== undefined && (
            <>
              <b>
                {resolvers[checked]}
                {result.dnsMs !== undefined &&
                  " · " + result.dnsMs + t(" мс", " ms")}
              </b>
              {result.dnsError === "missing dig" ? (
                t("На роутере нужен bind-dig", "Install bind-dig on the router")
              ) : result.dnsError === "NXDOMAIN" ||
                result.dnsError === "SERVFAIL" ? (
                result.dnsError
              ) : (
                <>
                  {result.aliases !== null && (
                    <b>{t("Цепочка CNAME", "CNAME chain")}</b>
                  )}
                  {result.aliases === null
                    ? t(
                        "DNS недоступен или цепочка некорректна. Укажите публичный домен.",
                        "DNS unavailable or invalid chain. Enter a public hostname.",
                      )
                    : result.aliases.length === 0
                      ? t(
                          "В ответе DNS нет псевдонимов",
                          "No aliases in DNS response",
                        )
                      : result.aliases.map((row, i) => (
                          <section className="aliasRule" key={row.name}>
                            <strong>
                              {i + 1}. {row.name}
                            </strong>
                            <small>{t("Сохранено", "Saved")}</small>
                            {decision(row.saved, false)}
                            <small>{t("Запущено", "Running")}</small>
                            {row.active ? decision(row.active, false) : "—"}
                          </section>
                        ))}
                </>
              )}
            </>
          )}
          {result.addresses && (
            <>
              <b>
                {t("Адреса IPv4", "IPv4 answers")} · {result.addresses.length}/
                {result.addressCount}
              </b>
              <small>
                {t(
                  "Правила для IP показаны отдельно. Общий адрес не меняет маршрут домена.",
                  "IP rules are shown separately. A shared IP does not change domain routing.",
                )}
              </small>
              {result.addresses.map((row) => {
                const valid = answers.some(
                  (a) => a.host === queried && a.ip === row.name,
                );
                const shared = answers.some(
                  (a) => a.host !== queried && a.ip === row.name,
                );
                return (
                  <section className="aliasRule" key={row.name}>
                    <strong>
                      {row.name} ·{" "}
                      {valid
                        ? "TTL " + row.ttl + t(" с", " s")
                        : t(
                            "TTL истёк · повторите проверку",
                            "TTL expired · check again",
                          )}
                    </strong>
                    {valid && (
                      <>
                        {shared && (
                          <small>
                            {t(
                              "Общий IP у нескольких проверенных доменов",
                              "Shared IP across checked domains",
                            )}
                          </small>
                        )}
                        <small>{t("Сохранено", "Saved")}</small>
                        {decision(row.saved, false)}
                        <small>{t("Запущено", "Running")}</small>
                        {row.active ? decision(row.active, false) : "—"}
                      </>
                    )}
                  </section>
                );
              })}
            </>
          )}
          {!lan && (
            <small>
              {t("Перехват LAN не подтверждён", "LAN interception unconfirmed")}
            </small>
          )}
        </output>
      )}
    </form>
  );
}
