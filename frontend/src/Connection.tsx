import { useEffect, useState, type ReactNode } from "react";
import { t } from "./lang";

type Counters = { up: number; down: number };
type Metrics = Awaited<ReturnType<NonNullable<Window["veyraMetrics"]>>>;
type Sample = Metrics & { observed: number; speed?: Counters };

export function sample(metrics: Metrics, observed: number, last?: Sample): Sample {
  const next: Sample = { ...metrics, observed };
  if (!last?.running || !next.running || !last.proxyBytes || !next.proxyBytes) return next;
  const seconds = (observed - last.observed) / 1000;
  const up = next.proxyBytes.up - last.proxyBytes.up;
  const down = next.proxyBytes.down - last.proxyBytes.down;
  if (seconds < 1 || seconds > 30 || up < 0 || down < 0 ||
      (next.uptimeSeconds != null && last.uptimeSeconds != null &&
        Math.abs(next.uptimeSeconds - last.uptimeSeconds - seconds) > 2)) return next;
  return { ...next, speed: { up: up / seconds, down: down / seconds } };
}

function rate(value?: number) {
  if (value == null) return "—";
  const units = t("Б/с КБ/с МБ/с ГБ/с", "B/s KB/s MB/s GB/s").split(" ");
  let i = 0;
  while (value >= 1000 && i < units.length - 1) {
    value /= 1000;
    i++;
  }
  return value.toFixed(i && value < 100 ? 1 : 0) + " " + units[i];
}

function Timer({ metrics }: { metrics?: Sample }) {
  const [now, setNow] = useState(() => performance.now());
  const start = metrics?.running && metrics.uptimeSeconds != null
    ? metrics.observed - metrics.uptimeSeconds * 1000 : null;
  useEffect(() => {
    if (start == null) return;
    const update = () => setNow(performance.now());
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [start]);
  if (start == null) return metrics?.running === false ? "00:00:00" : "—";
  const elapsed = Math.max(0, Math.floor((Math.max(now, metrics!.observed) - start) / 1000));
  return [Math.floor(elapsed / 3600), Math.floor(elapsed / 60) % 60, elapsed % 60]
    .map(part => String(part).padStart(2, "0")).join(":");
}

type Props = {
  metrics?: Sample;
  canStart: boolean;
  disabled: boolean;
  toggle: () => void;
  server?: ReactNode;
  detail?: string;
  children: ReactNode;
};

export function Connection({ metrics, canStart, disabled, toggle, server, detail, children }: Props) {
  const on = metrics?.running;
  const checking = metrics?.startup === "checking";
  const status = !metrics ? t("Нет данных", "No data")
    : checking ? t("Проверка запуска", "Checking startup")
    : on ? t("Veyra включена", "Veyra is on") : t("Veyra выключена", "Veyra is off");
  const toggleLabel = on ? t("Выключить Veyra", "Stop Veyra") : t("Включить Veyra", "Start Veyra");
  return <section className="connection" data-on={!!on} aria-label={t("Подключение", "Connection")}>
    <div className="readings">
      <div>
        <small><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 17V3m-6 6 6-6 6 6" /></svg>{t("Отдача", "Upload")}</small>
        <b>{rate(metrics?.speed?.up)}</b>
      </div>
      <div>
        <small><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7.5" /><path d="M10 6v4l3 2" /></svg>{t("Время", "Uptime")}</small>
        <b role="timer" aria-label={t("Время работы Xray", "Xray uptime")}><Timer metrics={metrics} /></b>
      </div>
      <div>
        <small><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3v14m-6-6 6 6 6-6" /></svg>{t("Загрузка", "Download")}</small>
        <b>{rate(metrics?.speed?.down)}</b>
      </div>
    </div>
    <button type="button" className="connectPower" title={toggleLabel} aria-label={toggleLabel}
      aria-describedby="veyra-state" onClick={toggle}
      disabled={disabled || !metrics || (on ? !window.veyra_stop : !canStart || !window.veyraApply)}>
      <svg viewBox="0 0 48 48" aria-hidden="true">
        <path d="M24 5v18M13 11a17 17 0 1 0 22 0" />
      </svg>
    </button>
    <div className="connectionInfo">
      <span id="veyra-state">{status}</span>
      {on && <strong>{server ?? t("Определяем сервер…", "Identifying server…")}</strong>}
      {on && detail && <span>{detail}</span>}
      {on === false && !canStart && <span>{t("Добавьте ключ или подписку для запуска", "Add a key or subscription to start")}</span>}
      {on && metrics?.proxyBytes === null && <span>{t("Скорость недоступна. Проверьте сбор статистики Xray в настройках.", "Rates unavailable. Check Xray statistics in Settings.")}</span>}
    </div>
    {children}
  </section>;
}
