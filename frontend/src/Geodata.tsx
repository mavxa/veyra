import { useEffect, useState } from "react";
import { t } from "./lang";
export type GeoStatus = {
  free: number;
  busy: boolean;
  daily: boolean;
  files: {
    kind: string;
    managed: boolean;
    backup: boolean;
    result: string;
    size: number;
  }[];
};
const messages: Record<string, string> = {
  updated: t("Обновлено", "Updated"),
  restored: t("Восстановлено", "Restored"),
  current: t("Актуально", "Up to date"),
  space: t("Недостаточно места или ОЗУ", "Insufficient space or RAM"),
  download: t("Загрузка…", "Downloading…"),
  fetchFailed: t("Ошибка загрузки APK", "APK download failed"),
  invalid: t(
    "Проверка базы или правил не прошла",
    "Database or rule validation failed",
  ),
  busy: t(
    "Настройки изменились. Повторите попытку.",
    "Configuration changed. Retry.",
  ),
};
export function Geodata() {
  const [info, set] = useState<GeoStatus>();
  const [pending, wait] = useState(false);
  const [failed, error] = useState(false);
  async function load(operation = "status", kind?: string) {
    wait(true);
    error(false);
    try {
      const call = window.veyraRequest!;
      if (operation !== "status") {
        if ((await call("geo", { operation, kind })).error) throw Error();
        if (kind) await new Promise((r) => setTimeout(r, 500));
      }
      const result = await call("geo", { operation: "status" });
      if (!result.geo) throw Error();
      set(result.geo);
    } catch {
      error(true);
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  useEffect(() => {
    if (!info?.busy || failed) return;
    const timer = setTimeout(() => void load(), 2000);
    return () => clearTimeout(timer);
  }, [info, failed]);
  if (failed)
    return (
      <button type="button" onClick={() => load()}>
        {t("Повторить запрос к менеджеру баз", "Retry database manager")}
      </button>
    );
  if (!info) return <span>…</span>;
  const disabled = pending || info.busy;
  return (
    <section className="geoAssets">
      <span>
        {t("Свободно", "Free")} · {(info.free / 1024).toFixed(1)} MiB{" "}
        {info.busy && t(" · Проверка…", " · Checking…")}
      </span>
      {info.files.map((f) => {
        const enough = info.free >= (f.kind === "geoip" ? 36864 : 13312);
        return (
          <div key={f.kind}>
            <strong>{f.kind === "geoip" ? "GeoIP" : "GeoSite"}</strong>
            <span>
              {f.size
                ? (f.size / 1048576).toFixed(1) +
                  " MiB · " +
                  (f.managed ? "Veyra" : "OpenWrt")
                : t("Нет базы", "Not installed")}
            </span>
            <button
              type="button"
              disabled={disabled || !enough}
              onClick={() => load("update", f.kind)}
            >
              {f.managed ? t("Обновить", "Update") : t("Загрузить", "Download")}
            </button>
            {f.backup && (
              <button
                type="button"
                disabled={disabled}
                onClick={() => load("rollback", f.kind)}
              >
                {t("Откатить", "Roll back")}
              </button>
            )}
            <span role="status">
              {!info.busy && messages[f.result]}
              {!enough && t(" · Мало места", " · Low space")}
            </span>
          </div>
        );
      })}
      <label>
        <input
          type="checkbox"
          checked={info.daily}
          disabled={
            disabled || (!info.daily && !info.files.some((f) => f.managed))
          }
          onChange={(e) => load(e.target.checked ? "daily" : "pause")}
        />
        {t("Обновлять базы Veyra раз в сутки", "Update Veyra databases daily")}
      </label>
      <p>
        {t(
          "Источник — репозитории OpenWrt. Новые данные загрузятся при следующем запуске Xray. Откат отключает автообновление обеих баз.",
          "Source: OpenWrt feeds. Changes take effect on the next Xray start. Rollback pauses daily updates for both databases.",
        )}
      </p>
    </section>
  );
}
