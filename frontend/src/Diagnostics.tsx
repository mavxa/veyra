import { useEffect, useState } from "react";
import { t } from "./lang";
import { profiles } from "./Settings";
type Report = {
  switches?: string[][];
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
  logs: string[];
};
declare global {
  interface Window {
    veyra_diagnostics?: () => Promise<Report>;
    veyra_stop?: () => Promise<{ stopped: boolean }>;
  }
}
export function Diagnostics({
  running,
  nodes,
}: {
  running?: boolean;
  nodes: { id: string; name: string }[];
}) {
  const [report, set] = useState<Report | null>();
  async function check() {
    set(undefined);
    try {
      set((await window.veyra_diagnostics?.()) ?? null);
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
  const events = report?.switches ?? [];
  const label = (id: string) =>
    nodes.find((n) => n.id === id)?.name ?? id.slice(0, 8);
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
          {[
            [
              "Xray " + report.version,
              running == null ? "—" : running ? ok : off,
            ],
            [t("DNS роутера", "Router DNS"), report.dns ? ok : fail],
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
        </>
      )}
    </section>
  );
}
