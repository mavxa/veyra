import { probeError, type History } from "./useLatency";
import { useEffect, useState } from "react";
import { t } from "./lang";
import { profiles } from "./Settings";
import { read, save } from "./history";
function Watchdog({ rows }: { rows: string[][] }) {
  const labels: Record<string, string> = {
    ok: t("Связь есть", "Online"),
    suspect: t("Повторная проверка", "Rechecking"),
    offline: t("Сбой связи · автовыбор на паузе", "Outage · auto selection paused"),
    partial: t("Доступен только прокси", "Only proxy reachable"),
    dns: t("Сбой DNS", "DNS failed"),
    proxy: t("Сбой прокси", "Proxy failed"),
  };
  const stale = Date.now() / 1000 - Number(rows[0][0]) >= 45;
  return (
    <details>
      <summary>Network Watchdog · {stale ? t("Нет свежих данных", "Stale sample") : labels[rows[0][1]]}</summary>
      <small>{t("Последний замер и изменения состояния до перезапуска роутера. Прочерк — тест не выполнялся.", "Latest sample and state changes until reboot. A dash means the test was skipped.")}</small>
      {rows.map(([ts, state, gw, a, b, https, dns, proxy, cpu, ram, ct], i) => {
        const mark = (v: string) => v === "1" ? "✓" : v === "0" ? "×" : "—";
        return (
          <p key={i}>
            <b>{new Date(Number(ts) * 1000).toLocaleString()} · {labels[state]}</b><br />
            {t("Шлюз", "Gateway")} {mark(gw)} · 1.1.1.1 {mark(a)} · 8.8.8.8 {mark(b)} · HTTPS {mark(https)} · DNS {mark(dns)} · Xray {mark(proxy)}<br />
            <small>CPU {cpu}% · {t("Свободно", "Available")} {ram} MiB · Conntrack {ct}</small>
          </p>
        );
      })}
    </details>
  );
}

type Report = {
  watchdog?: string[][];
  counts?: [number, number, number] | null;
  adguard?: boolean;
  adguardDns?: boolean | null;
  lanDns?: boolean | null;
  switches?: string[][];
  decisions?: { reserve?: boolean; policy: string; tag: string; age: number; id: number; network: string; port: number }[];
  groupEvents?: {
    time: number;
    group: string;
    decision: { state: "primary" | "reserve" | "block" | "direct"; ids: string[]; count?: number };
  }[];
  ram?: string;
  load?: string;
  cpu?: string;
  version: string;
  dns: boolean;
  https: boolean;
  nft: boolean;
  sing: boolean;
  podkop: boolean;
  boot: boolean;
  podboot: boolean;
  detectEvents?: string[][];
  logs: string[];
};
declare global {
  interface Window {
    veyra_diagnostics?: () => Promise<Report>;
    veyra_stop?: () => Promise<{ stopped: boolean }>;
  }
}
export function Diagnostics({
  logs,
  inspectHost,
  running,
  past,
  nodes,
}: {
  logs: boolean;
  inspectHost: (host: string) => void;
  running?: boolean;
  past: History;
  nodes: { id: string; name: string }[];
}) {
  const [report, set] = useState<Report | null>();
  const [history, update] = useState<number[][]>(
    () => read<number[][]>("dns") ?? [],
  );
  async function check() {
    set(undefined);
    try {
      const next = await window.veyra_diagnostics?.();
      if (next?.counts) {
        const samples = [[Date.now(), ...next.counts], ...history]
          .filter(([ts]) => Date.now() - ts < 300000)
          .slice(0, 12);
        update(samples);
        save("dns", samples);
      }
      set(next ?? null);
    } catch {
      set(null);
    }
  }
  useEffect(() => {
    void check();
  }, [running]);
  if (report === undefined)
    return (
      <p role="status">
        {t("Проверяем DNS и HTTPS…", "Testing DNS and HTTPS…")}
      </p>
    );
  const known = new Set(nodes.map((n) => n.id));
  const failures = Object.entries(past)
    .filter(([id]) => known.has(id))
    .flatMap(([id, rows]) =>
      rows
        .filter(([, ms]) => ms === null)
        .map(([time, , reason]) => ({ id, time, reason })),
    )
    .sort((a, b) => b.time - a.time)
    .slice(0, 40);
  const events = report?.switches ?? [];
  const label = (id: string) =>
    nodes.find((n) => n.id === id)?.name ?? id.slice(0, 8);
  const destinations = {
    primary: t("Основная группа", "Primary group"),
    reserve: t("Резерв", "Reserve"),
    block: t("Нет доступных серверов · блокировка", "No servers available · blocked"),
    direct: t("Нет доступных серверов · напрямую", "No servers available · direct"),
  };
  const reasons: Record<string, string> = {
    initial: t("Первый выбор", "Initial"),
    score: t("Лучший результат", "Better score"),
    failed: t("Два сбоя", "Two failures"),
    empty: t("Нет кандидатов", "No candidates"),
    error: t("Ошибка Xray", "Xray error"),
  };
  const on = t("Вкл", "On"),
    off = t("Выкл", "Off"),
    ok = t("Работает", "OK"),
    fail = t("Ошибка", "Failed");
  return (
    <section className="diag">
      <button onClick={check}>{t("Повторить проверку", "Run again")}</button>
      {!report ? (
        <p role="alert">
          {t("Диагностика недоступна", "Diagnostics unavailable")}
        </p>
      ) : (
        <>
          {logs ? null : <>
          {[
            [
              "Xray " + report.version,
              running == null ? "—" : running ? ok : off,
            ],
            [t("DNS роутера", "Router DNS"), report.dns ? ok : fail],
            [
              "DNS · LAN",
              report.lanDns == null ? "—" : report.lanDns ? ok : fail,
            ],
            [
              "AdGuard Home",
              report.adguard == null ? "—" : report.adguard ? on : off,
            ],
            [
              "dnsmasq → AdGuard Home · DNS",
              report.adguardDns == null ? "—" : report.adguardDns ? ok : fail,
            ],
            [
              t("HTTPS через Xray", "HTTPS via Xray"),
              running ? (report.https ? ok : fail) : "—",
            ],
            [
              t("Доступно RAM", "Available RAM"),
              report.ram ? report.ram + " MiB" : "—",
            ],
            ["CPU", report.cpu ? report.cpu + "%" : "—"],
            [t("Нагрузка за минуту", "1 min load"), report.load ?? "—"],
            ["LAN · nftables", report.nft ? on : off],
            ["sing-box", report.sing ? on : off],
            ["Podkop · nftables", report.podkop ? on : off],
            [
              t("Автозагрузка", "On boot"),
              [report.boot && "Veyra", report.podboot && "Podkop"]
                .filter(Boolean)
                .join(" + ") || off,
            ],
          ].map(([label, value]) => (
            <div key={label}>
              <span>{label}</span>
              <b data-error={value === fail}>{value}</b>
            </div>
          ))}
          {!!report.watchdog?.length && <Watchdog rows={report.watchdog} />}
          {report.counts && (
            <details>
              <summary>{t("Счётчики DNS", "DNS counters")} · dnsmasq</summary>
              <small>
                {t(
                  "С начала работы dnsmasq. Снимки за 5 минут при проверке, без адресов и доменов.",
                  "Since dnsmasq startup. Snapshots on checks over 5 minutes, without addresses or domains.",
                )}
              </small>
              <pre>
                {t(
                  "Время · Переслано · Локально · Без ответа",
                  "Time · Forwarded · Local · Unanswered",
                ) +
                  "\n" +
                  history
                    .map(([ts, ...counts]) =>
                      [new Date(ts).toLocaleTimeString(), ...counts].join(
                        " · ",
                      ),
                    )
                    .join("\n")}
              </pre>
            </details>
          )}
          </>}
          {logs && <>
          <h3>{t("Сбои проверок HTTPS", "HTTPS probe failures")}</h3>
          <pre>
            {failures
              .map(
                ({ id, time, reason }) =>
                  new Date(time * 1000).toLocaleString() +
                  " · " +
                  label(id) +
                  " · " +
                  probeError(reason),
              )
              .join("\n") || t("Нет сбоев в истории", "No failures recorded")}
          </pre>
          <h3>Auto Detect · {t("Изменения маршрутов", "Route changes")}</h3>
          {report.detectEvents?.length ? (
            <>
              <small>
                {t(
                  "Выберите домен, чтобы проверить текущий маршрут. Учитывается IP устройства из формы проверки.",
                  "Select a domain to check its current route using the device IP in the inspector.",
                )}
              </small>
              <section className="detectLog">
                {report.detectEvents.map(([ts, action, host], i) => (
                  <div key={i}>
                    <span>
                      {new Date(+ts * 1000).toLocaleString()} ·{" "}
                      {action === "added"
                        ? t("Правило добавлено", "Rule added")
                        : t("Правило снято", "Rule removed")}
                    </span>
                    <button onClick={() => inspectHost(host)}>{host}</button>
                  </div>
                ))}
              </section>
            </>
          ) : (
            <p>{t("Пока нет изменений", "No changes yet")}</p>
          )}
          {!!report.decisions?.length && <>
            <h3>{t("Решения Xray за минуту", "Xray decisions in the last minute")}</h3>
            <pre>{report.decisions.map(({policy, tag, age, id, network, port, reserve}) =>
              "#" + id + " · " + age + t(" с назад", "s ago") + " · " + policy + " · " +
              (reserve ? t("Резерв · ", "Reserve · ") : "") + network + "/" + port + " → " + (tag.startsWith("node-") ? label(tag.slice(5)) : tag)
            ).join("\n")}</pre>
          </>}
          <h3>{t("Переключения групп", "Group failover")}</h3>
          <small>
            {t(
              "Кандидаты leastPing и leastLoad каждые 30 с. Краткие изменения между проверками могут не попасть в журнал.",
              "leastPing and leastLoad candidates sampled every 30 seconds. Brief changes between checks may be missed.",
            )}
          </small>
          <pre>
            {report.groupEvents
              ?.map(({ time, group, decision }) =>
                [
                  new Date(time * 1000).toLocaleString(),
                  group,
                  destinations[decision.state],
                  decision.ids.map(label).join(", "),
                  decision.count && decision.count > decision.ids.length
                    ? "+" + (decision.count - decision.ids.length)
                    : "",
                ].filter(Boolean).join(" · "),
              )
              .join("\n") || t("Нет событий", "No events")}
          </pre>
          <h3>{t("История автовыбора", "Auto-selection history")}</h3>
          <small>
            {t(
              "Смен сервера в последних 64 событиях",
              "Switches in the last 64 events",
            )}{" "}
            ·{" "}
            {
              events.filter(
                ([, a, b, reason]) =>
                  a !== "-" && b !== "-" && reason !== "error",
              ).length
            }
          </small>
          <pre>
            {events
              .map(([ts, a, b, reason, p]) =>
                [
                  new Date(Number(ts) * 1000).toLocaleString(),
                  profiles[Number(p)],
                  reasons[reason] ?? reason,
                  label(a) + " → " + label(b),
                ].join(" · "),
              )
              .join("\n") || t("Нет событий", "No events")}
          </pre>
          <h3>{t("Системный журнал", "System log")}</h3>
          <small>
            {t(
              "Последние 40 событий без адресов и ключей · время роутера",
              "Latest 40 events without addresses or keys · router time",
            )}
          </small>
          <pre>{report.logs.join("\n") || t("Нет событий", "No events")}</pre>
          </>}
        </>
      )}
    </section>
  );
}
