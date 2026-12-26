import { useEffect, useState } from "react";
type Options = {
  iface: string;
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
export function Settings() {
  const [options, set] = useState<Options>(),
    [message, note] = useState(""),
    [saving, wait] = useState(false);
  useEffect(() => {
    window
      .veyraSettings?.()
      .then(set)
      .catch(() => note("Не удалось прочитать UCI"));
  }, []);
  if (!options) return <p>{message || "Загрузка настроек…"}</p>;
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
            "Сохранено в UCI. Нажмите «Применить каталог» для перезапуска Veyra.",
          );
        } catch {
          note("Не удалось сохранить настройки. Проверьте конфигурацию LAN.");
        } finally {
          wait(false);
        }
      }}
    >
      <h2>Локальная сеть</h2>
      <span>
        {options.iface || "Интерфейс не задан"} {options.ip}
      </span>
      {(
        [
          ["lan", "Направлять трафик LAN через Xray"],
          ["dns", "Перенаправлять DNS на роутер (порт 53)"],
          ["quic", "Блокировать UDP 443 (QUIC, IPv4)"],
          ["ntp", "Направлять NTP напрямую (UDP 123)"],
        ] as const
      ).map(([key, title]) => (
        <label key={key}>
          {title}
          <input
            type="checkbox"
            role="switch"
            disabled={saving || (key !== "lan" && !options.lan)}
            checked={options[key]}
            onChange={(e) => set({ ...options, [key]: e.target.checked })}
          />
        </label>
      ))}
      <h2>Контроль связи</h2>
      <span>
        При сбое трафик пойдёт напрямую до восстановления прокси. Отключение LAN
        оставит только локальный SOCKS.
      </span>
      {(
        [
          ["interval", "Интервал проверок, с", [5, 10, 15]],
          ["failures", "Ошибок подряд до обхода прокси", [2, 3, 4]],
        ] as const
      ).map(([key, title, values]) => (
        <label key={key}>
          {title}
          <select
            disabled={saving || !options.lan}
            value={options[key]}
            onChange={(e) => set({ ...options, [key]: Number(e.target.value) })}
          >
            {values.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
      ))}
      <button className="accent" disabled={saving || !options.iface}>
        Сохранить настройки
      </button>
      <span aria-live="polite">{message}</span>
    </form>
  );
}
