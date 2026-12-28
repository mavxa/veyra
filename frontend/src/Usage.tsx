import { useEffect, useState } from "react";
import { t } from "./lang";
type Bytes = [number, number];
type Report = {
  periods: Record<string, Bytes>[];
  truncated: boolean;
  updated: number;
  hourly?: Record<string, Bytes>;
};
declare global {
  interface Window {
    veyra_usage?: () => Promise<Report>;
  }
}
function traffic([up, down]: Bytes) {
  const fmt = (n: number) =>
    n < 1024
      ? n + " B"
      : n < 1048576
        ? (n / 1024).toFixed(1) + " KiB"
        : (n / 1048576).toFixed(2) + " MiB";
  return "↓ " + fmt(down) + " · ↑ " + fmt(up);
}
function Timeline({ report, period }: { report: Report; period: number }) {
  const count = [1, 24, 168][period];
  const series = Array.from({ length: count }, (_, i) => {
    const h = Math.floor(report.updated / 3600) - count + 1 + i;
    return { time: new Date(h * 3600000), pair: report.hourly?.[h] };
  });
  const peak = Math.max(
    1,
    ...series.map(({ pair }) => (pair ? pair[0] + pair[1] : 0)),
  );
  const [hover, set] = useState<number>();
  const item = series[hover ?? -1] ?? series[count - 1];
  const text = (x: typeof item) =>
    x.time.toLocaleString() +
    " · " +
    (x.pair ? traffic(x.pair) : t("Нет замера", "No sample"));
  return (
    <figure className="trafficChart">
      <figcaption>{text(item)}</figcaption>
      <section onMouseLeave={() => set(undefined)}>
        {series.map((x, i) => (
          <button
            type="button"
            key={i}
            aria-label={text(x)}
            onMouseEnter={() => set(i)}
            onClick={() => set(i)}
            onFocus={() => set(i)}
            onBlur={() => set(undefined)}
          >
            {[1, 0].map((k) => (
              <i
                key={k}
                style={{ height: (100 * (x.pair?.[k] ?? 0)) / peak + "%" }}
              />
            ))}
          </button>
        ))}
      </section>
      <footer>
        <span>{series[0].time.toLocaleDateString()}</span>
        <strong>↓ {t("Входящий", "Download")}</strong>
        <span>↑ {t("Исходящий", "Upload")}</span>
      </footer>
    </figure>
  );
}
export function Usage({
  nodes,
  label,
}: {
  nodes: { id: string; name: string; source: string }[];
  label: (s: string) => string;
}) {
  const [report, set] = useState<Report | null>();
  const [period, choose] = useState(1);
  const [sources, group] = useState(true);
  const [limit, show] = useState(50);
  async function refresh() {
    set(undefined);
    try {
      const r = await window.veyra_usage?.();
      set(r?.periods?.length === 3 ? r : null);
    } catch {
      set(null);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  const byId = new Map<string, Set<string>>();
  const names = new Map<string, string>();
  for (const n of nodes) {
    const set = byId.get(n.id) ?? new Set();
    set.add(n.source);
    byId.set(n.id, set);
    names.set(n.id, n.name);
  }
  const rows = new Map<string, Bytes>();
  const total: Bytes = [0, 0];
  for (const [id, pair] of Object.entries(report?.periods[period] ?? {})) {
    const ids = byId.get(id);
    const key = !sources ? id : !ids ? "" : ids.size === 1 ? [...ids][0] : "\0";
    const counts = rows.get(key) ?? [0, 0];
    for (let i = 0; i < 2; i++) {
      total[i] += pair[i];
      counts[i] += pair[i];
    }
    rows.set(key, counts);
  }
  return (
    <section className="diag">
      <div>
        <select
          aria-label={t("Период", "Period")}
          value={period}
          onChange={(e) => choose(+e.target.value)}
        >
          {[
            t("Текущий час", "Current hour"),
            t("24 часа", "24 hours"),
            t("7 дней", "7 days"),
          ].map((s, i) => (
            <option key={i} value={i}>
              {s}
            </option>
          ))}
        </select>
        <select
          aria-label={t("Группировка", "Group by")}
          value={Number(sources)}
          onChange={(e) => group(e.target.value === "1")}
        >
          <option value="1">{t("По источникам", "By source")}</option>
          <option value="0">{t("По серверам", "By server")}</option>
        </select>
        <button disabled={report === undefined} onClick={refresh}>
          {t("Обновить", "Refresh")}
        </button>
      </div>
      {report === undefined ? (
        "…"
      ) : !report ? (
        <p role="status">
          {t(
            "Нет данных Xray. Включите статистику в настройках и перезапустите Veyra. Если сбор уже включён, повторите запрос.",
            "No Xray data. Enable statistics in settings and restart Veyra. If already enabled, retry.",
          )}
        </p>
      ) : (
        <>
          <p>
            {t(
              "Трафик прокси по часам, включая проверки. Опрос каждые 5 минут. Сброс при перезагрузке роутера.",
              "Hourly proxy traffic including probes. Sampled every 5 minutes. Cleared on router reboot.",
            )}{" "}
            · {new Date(report.updated * 1000).toLocaleTimeString()}
          </p>
          {report.hourly && (
            <Timeline key={period} report={report} period={period} />
          )}
          {report.truncated && (
            <p role="status">
              {t(
                "Старые данные удалены из-за лимита памяти.",
                "Memory limit reached. Older data was removed.",
              )}
            </p>
          )}
          <div>
            <strong>{t("Всего", "Total")}</strong>
            <b>{traffic(total)}</b>
          </div>
          {[...rows]
            .sort(([, a], [, b]) => b[0] + b[1] - a[0] - a[1])
            .slice(0, limit)
            .map(([key, v]) => (
              <div key={key}>
                <span>
                  {!sources
                    ? (names.get(key) ?? key.slice(0, 8))
                    : !key
                      ? t("Удалённые", "Removed")
                      : key === "\0"
                        ? t("Несколько источников", "Shared")
                        : label(key)}
                </span>
                <span>{traffic(v)}</span>
                <meter
                  className="share"
                  min={0}
                  max={Math.max(1, total[0] + total[1])}
                  value={v[0] + v[1]}
                  aria-label={t("Доля трафика", "Traffic share")}
                />
              </div>
            ))}
          {rows.size > limit && (
            <button onClick={() => show(limit + 50)}>{t("Ещё", "More")}</button>
          )}
        </>
      )}
    </section>
  );
}
