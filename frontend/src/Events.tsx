import { t } from "./lang";

const descriptions = {
  offline: t("Пропал доступ в интернет", "Internet connection lost"),
  ok: t("Связь восстановлена", "Connectivity restored"),
  proxy: t("Прокси не отвечает", "Proxy unavailable"),
  dns: t("DNS не отвечает", "DNS unavailable"),
  partial: t("Прямое подключение недоступно", "Direct connection unavailable"),
  added: t("Автоопределение добавило домен", "Auto Detect added a domain"),
  removed: t("Домен удалён из автоопределения", "Domain removed from Auto Detect"),
  restored: t("Возврат к предыдущей конфигурации Xray", "Previous Xray configuration restored"),
  prepare: t("Откат при подготовке запуска Xray", "Rollback during Xray preparation"),
  exit: t("Откат после остановки Xray", "Rollback after Xray exited"),
  timeout: t("Откат после 45 секунд без связи", "Rollback after 45 seconds without connectivity"),
  respawn: t("Откат после перезапуска службы", "Rollback after service restart"),
};
export type RecentEvent = { time: number; kind: keyof typeof descriptions; host?: string | null };

function Stamp({ time }: { time: number }) {
  const date = new Date(time * 1000);
  const today = date.toDateString() === new Date().toDateString();
  return <time dateTime={date.toISOString()} title={date.toLocaleString()}>
    {!today && date.toLocaleDateString(undefined, { day: "numeric", month: "short" }) + " "}
    {date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false })}
  </time>;
}

export function Events({ events = [] }: { events?: RecentEvent[] }) {
  return <section className="recent" aria-labelledby="recent-title">
    <h3 id="recent-title">{t("Важные события", "Recent events")}</h3>
    {!events.length && <small>{t(
      "Здесь появятся сбои связи, восстановления и изменения автоопределения.",
      "Connection issues, recoveries and Auto Detect changes will appear here.",
    )}</small>}
    {events.map(({ time, kind, host }, index) => {
      const icon = kind === "ok" ? "check" : kind === "added" || kind === "removed" ? "domain" : "issue";
      return <div key={index}>
        <svg aria-hidden="true" className={icon} width="18" height="18" viewBox="0 0 24 24"
          fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <circle cx="12" cy="12" r="9" />
          <path d={icon === "check" ? "M8 12l3 3 5-6" : icon === "domain"
            ? "M3 12h18M12 3q-8 9 0 18q8-9 0-18" : "M12 7v6m0 3v0.2"} />
        </svg>
        <span>{descriptions[kind]}{host && <bdi> · {host}</bdi>}</span>
        <Stamp time={time} />
      </div>;
    })}
  </section>;
}
