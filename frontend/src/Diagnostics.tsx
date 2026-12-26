import { useEffect, useState } from "react";
import { t } from "./lang";
type Report = {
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
export function Diagnostics({ running }: { running?: boolean }) {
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
