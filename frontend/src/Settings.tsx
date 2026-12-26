import { t } from "./lang";
import { useEffect, useState } from "react";
type Options = {
  iface: string;
  parallel: number;
  stable: boolean;
  ip: string;
  lan: boolean;
  dns: boolean;
  quic: boolean;
  ntp: boolean;
  interval: number;
  failures: number;
  error?: boolean;
};
declare global {
  interface Window {
    veyraSettings?: () => Promise<Options>;
    veyraConfigure?: (payload: string) => Promise<Options>;
  }
}
export function Settings({
  mode,
  count,
  changeMode,
}: {
  mode: string;
  count: number;
  changeMode: (mode: string) => void;
}) {
  const [options, set] = useState<Options>(),
    [message, note] = useState(""),
    [saving, wait] = useState(false);
  useEffect(() => {
    window
      .veyraSettings?.()
      .then(set)
      .catch(() => note(t("Не удалось прочитать UCI", "Could not read UCI")));
  }, []);
  if (!options)
    return (
      <p>{message || t("Загрузка настроек…", "Loading settings\u2026")}</p>
    );
  return (
    <form
      className="settings"
      onSubmit={async (e) => {
        e.preventDefault();
        wait(true);
        try {
          const response = await window.veyraConfigure!(
            JSON.stringify(options),
          );
          if (response.error) throw Error();
          set(response);
          note(
            t(
              "Сохранено в UCI. Нажмите «Применить каталог» для перезапуска Veyra.",
              "Saved to UCI. Choose Apply catalog to restart Veyra.",
            ),
          );
        } catch {
          note(
            t(
              "Не удалось сохранить настройки. Проверьте конфигурацию LAN.",
              "Could not save settings. Check LAN configuration.",
            ),
          );
        } finally {
          wait(false);
        }
      }}
    >
      <h2>
        {t("Избранные серверы", "Favorite servers")} · {count}
      </h2>
      <label>
        {t("Автовыбор серверов", "Automatic server pool")}
        <select
          disabled={saving}
          value={mode}
          onChange={(e) => changeMode(e.target.value)}
        >
          <option value="all">{t("Все на равных", "All equally")}</option>
          <option value="prefer" disabled={!options.stable}>
            {t("Приоритет избранных", "Prefer favorites")}
          </option>
          <option value="only" disabled={!count}>
            {t("Только избранные", "Favorites only")}
          </option>
        </select>
      </label>
      <span>
        {!count
          ? t(
              "Поставьте звезду рядом с включённым сервером. ",
              "Star an enabled server. ",
            )
          : ""}
        {t(
          "Приоритет уменьшает оценку задержки на 15% при стабильном автовыборе. Режим сохраняется сразу. Для запуска нажмите «Применить каталог». Ручное закрепление важнее автовыбора.",
          "Stable selection discounts favorite latency by 15%. Mode saves immediately. Apply the catalog to activate it. A manual pin takes precedence.",
        )}
      </span>
      <h2>{t("Локальная сеть", "Local network")}</h2>
      <span>
        {options.iface || t("Интерфейс не задан", "No interface configured")}{" "}
        {options.ip}
      </span>
      {(
        [
          ["stable", t("Стабильный автовыбор", "Stable automatic selection")],
          [
            "lan",
            t(
              "Направлять трафик LAN через Xray",
              "Route LAN traffic through Xray",
            ),
          ],
          [
            "dns",
            t(
              "Перенаправлять DNS на роутер (порт 53)",
              "Redirect DNS to router (port 53)",
            ),
          ],
          [
            "quic",
            t("Блокировать UDP 443 (QUIC, IPv4)", "Block UDP 443 (QUIC, IPv4)"),
          ],
          [
            "ntp",
            t(
              "Направлять NTP напрямую (UDP 123)",
              "Route NTP directly (UDP 123)",
            ),
          ],
        ] as const
      ).map(([key, title]) => (
        <label key={key}>
          {title}
          <input
            type="checkbox"
            role="switch"
            disabled={
              saving ||
              (key === "stable" && mode === "prefer" && options.stable) ||
              (key !== "lan" && key !== "stable" && !options.lan)
            }
            checked={options[key]}
            onChange={(e) => set({ ...options, [key]: e.target.checked })}
          />
        </label>
      ))}
      <h2>{t("Контроль связи", "Health checks")}</h2>
      <span>
        {t(
          "При сбое трафик пойдёт напрямую до восстановления прокси. Отключение LAN оставит только локальный SOCKS.",
          "Traffic goes direct during outages. Disabling LAN leaves only local SOCKS.",
        )}
      </span>
      {(
        [
          [
            "parallel",
            t("Одновременные проверки", "Parallel checks"),
            [1, 3, 5, 10, 0],
          ],
          [
            "interval",
            t("Интервал проверок, с", "Probe interval, seconds"),
            [5, 10, 15],
          ],
          [
            "failures",
            t(
              "Ошибок подряд до обхода прокси",
              "Failures before direct fallback",
            ),
            [2, 3, 4],
          ],
        ] as const
      ).map(([key, title, values]) => (
        <label key={key}>
          {title}
          <select
            disabled={saving || (key !== "parallel" && !options.lan)}
            value={options[key]}
            onChange={(e) => set({ ...options, [key]: Number(e.target.value) })}
          >
            {values.map((v) => (
              <option key={v} value={v}>
                {v || t("Все доступные", "All available")}
              </option>
            ))}
          </select>
        </label>
      ))}
      <button className="accent" disabled={saving || !options.iface}>
        {t("Сохранить настройки", "Save settings")}
      </button>
      <span aria-live="polite">{message}</span>
    </form>
  );
}
