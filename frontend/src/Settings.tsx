import { changeLanguage, language, t } from "./lang";
import { useEffect, useState } from "react";
export type Client = {
  bytes?: number;
  observed?: number | null;
  hour?: number | null;
  week?: number | null;
  sampled?: number;
  partial?: boolean;
  ip: string;
  mac: string;
  name: string;
  recent: boolean;
};
export const profiles = [
  t("Баланс", "Balanced"),
  t("Игры", "Gaming"),
  t("Стриминг", "Streaming"),
  t("Стабильность", "Stability"),
  t("Избранные", "Favorites"),
  t("Свой профиль", "Custom"),
];
type Options = {
  list_limit?: number;
  rule_limit?: number;
  detect_limit?: number;
  event_limit?: number;
  probe_history?: number;
  available?: number;
  total?: number;
  storage?: number;
  auto_lists?: boolean;
  probe_new?: boolean;
  auto_pool?: boolean;
  usage?: boolean;
  usage_usb?: boolean;
  resolver?: string;
  dnsproxy?: boolean;
  trace?: boolean;
  hybrid?: boolean;
  fail_closed?: boolean;
  detect?: boolean;
  profile: number;
  loss: number;
  jitter: number;
  clients?: Client[];
  iface: string;
  devices?: string[];
  parallel: number;
  stable: boolean;
  ip: string;
  lan: boolean;
  dns: boolean;
  quic: boolean;
  ntp: boolean;
  interval: number;
  failures: number;
  health_minutes: number;
  sweep_minutes: number;
  hold_minutes: number;
  switch_percent: number;
  probe_timeout: number;
  error?: boolean;
};
declare global {
  interface Window {
    veyraSettings?: () => Promise<Options>;
    veyraConfigure?: (payload: string) => Promise<Options>;
  }
}
const presets = [
  { title: t("Экономный", "Economy"), values: { parallel: 1, list_limit: 64, rule_limit: 20000, detect_limit: 250, event_limit: 50, probe_history: 5 } },
  { title: t("Сбалансированный", "Balanced"), values: { parallel: 5, list_limit: 128, rule_limit: 50000, detect_limit: 1000, event_limit: 250, probe_history: 8 } },
  { title: t("Производительный", "Performance"), values: { parallel: 3, list_limit: 256, rule_limit: 100000, detect_limit: 500, event_limit: 50, probe_history: 5 } },
  { title: t("Полный", "Full"), values: { parallel: 10, list_limit: 256, rule_limit: 100000, detect_limit: 2000, event_limit: 500, probe_history: 12 } },
];

export function Settings({
  dnsOnly,
  mode,
  count,
  changeMode,
}: {
  dnsOnly: boolean;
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
  const { total, available, storage } = options;
  const recommended = total == null || available == null || storage == null ? -1
    : total < 224 || available < 64 || storage < 16 ? 0
    : total >= 448 && available >= 128 && storage >= 64 ? (available >= 192 ? 3 : 2) : 1;
  const active = presets.findIndex(({ values }) =>
    Object.entries(values).every(([key, value]) => options[key as keyof Options] === value));
  return (
    <form
      className="settings"
      onSubmit={async (e) => {
        e.preventDefault();
        wait(true);
        try {
          const response = await window.veyraConfigure!(
            JSON.stringify({
              ...options,
              clients: undefined,
              devices: undefined,
              available: undefined,
              total: undefined,
              storage: undefined,
            }),
          );
          if (response.error) throw Error();
          set(response);
          note(
            t(
              "Сохранено в UCI. Нажмите «Применить и перезапустить» для перезапуска Veyra.",
              "Saved to UCI. Choose Apply and restart to restart Veyra.",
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
      {!dnsOnly && <>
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
          "Приоритет уменьшает оценку задержки на 15% при стабильном автовыборе. Режим сохраняется сразу. Для запуска нажмите «Применить и перезапустить». Ручное закрепление важнее автовыбора.",
          "Stable selection discounts favorite latency by 15%. Mode saves immediately. Apply the catalog to activate it. A manual pin takes precedence.",
        )}
      </span>
      </>}
      <h2>{dnsOnly ? t("Настройки DNS","DNS settings") : t("Локальная сеть", "Local network")}</h2>
      <span>
        {options.iface || t("Интерфейс не задан", "No interface configured")}{" "}
        {options.ip}
      </span>
      {(
        [
          [
            "auto_lists",
            t(
              "Применять проверенные HTTPS-списки по расписанию без перезапуска",
              "Apply validated scheduled HTTPS lists without restart",
            ),
          ],
          [
            "trace",
            t(
              "Показывать недавние решения Xray в инспекторе (нужен перезапуск)",
              "Show recent Xray decisions in the inspector (restart required)",
            ),
          ],
          [
            "usage",
            t(
              "Статистика трафика в ОЗУ до 7 дней (нужен перезапуск)",
              "Traffic in RAM for up to 7 days (restart required)",
            ),
          ],
          [
            "usage_usb",
            t("Архив статистики на USB · /mnt/veyra-stats (включает MAC-адреса)", "USB statistics · /mnt/veyra-stats (includes MAC addresses)"),
          ],
          [
            "probe_new",
            t(
              "Проверять новые серверы подписок в фоне без переключения",
              "Test new subscription servers in the background without switching",
            ),
          ],
          [
            "auto_pool",
            t(
              "Обновлять пул по расписанию после проверки серверов (нужен перезапуск)",
              "Apply scheduled pool updates after testing servers (restart required)",
            ),
          ],
          ["stable", t("Стабильный автовыбор", "Stable automatic selection")],
          [
            "lan",
            t(
              "Направлять трафик LAN через Xray",
              "Route LAN traffic through Xray",
            ),
          ],
          [
            "fail_closed",
            t(
              "Блокировать перехватываемый трафик при сбое прокси",
              "Block intercepted traffic on proxy failure",
            ),
          ],
          [
            "detect",
            t(
              "Auto Detect · проверять сбои HTTPS (экспериментально)",
              "Auto Detect · check HTTPS failures (experimental)",
            ),
          ],
          [
            "hybrid",
            t(
              "Гибридный перехват · веб, сети и устройства из правил",
              "Hybrid interception · web traffic, listed networks and devices",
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
      ).filter(([key]) => (key === "dns") === dnsOnly).map(([key, title]) => (
        <label key={key}>
          {title}
          <input
            type="checkbox"
            role="switch"
            disabled={
              saving ||
              (key === "usage_usb" && !options.usage) ||
              (key === "stable" && mode === "prefer" && options.stable) ||
              (key !== "probe_new" &&
                key !== "usage" &&
                key !== "usage_usb" &&
                key !== "trace" &&
                key !== "lan" &&
                key !== "stable" &&
                !options.lan)
            }
            checked={!!options[key]}
            onChange={(e) => set({ ...options, [key]: e.target.checked })}
          />
        </label>
      ))}
      {!dnsOnly && options.auto_pool && (
        <span>
          {t(
            "Для автовыбора без групп и цепочек. Xray включит локальный HandlerService. За одно обновление можно добавить до пяти серверов. Старые серверы останутся в памяти до перезапуска. Если проверка не пройдёт, новый каталог сохранится, а трафик останется на прежнем пуле.",
            "For automatic selection without groups or chains. Xray enables the local HandlerService. Each update can add up to five servers. Retired servers stay in memory until restart. If verification fails, Veyra keeps the new catalog and continues using the previous pool.",
          )}
        </span>
      )}
      {dnsOnly ? <>
      <label>
        {t("Локальный DNS · 127.0.0.1:10553", "Local DNS · 127.0.0.1:10553")}
        <select value={options.resolver ?? "off"} disabled={saving}
          onChange={(e) => set({ ...options, resolver: e.target.value })}>
          <option value="off">{t("Выключен", "Off")}</option>
          {["cloudflare", "google"].flatMap(provider => ["doh", "dot"].map(protocol => (
            <option key={provider + protocol} value={provider + "-" + protocol} disabled={!options.dnsproxy}>
              {provider === "google" ? "Google" : "Cloudflare"} · {protocol === "doh" ? "DoH" : "DoT"}
            </option>
          )))}
        </select>
      </label>
      <small>{options.dnsproxy
        ? t("После перезапуска проверьте DNS в инспекторе. Подключение к AdGuard Home или dnsmasq вручную. Кэш 1 МиБ.", "After restart, test in the inspector. Connect to AdGuard Home or dnsmasq manually. 1 MiB cache.")
        : t("Для локального DNS нужен пакет dnsproxy.", "Local DNS requires dnsproxy.")}</small>
      </> : <>
      <h2>{t("Контроль связи", "Health checks")}</h2>
      <span>
        {options.lan && options.fail_closed ? t(
          "После запуска правила блокируют перехватываемые TCP и UDP при потере связи. В гибридном режиме это затронет и прямые сайты на веб-портах. Остановка Veyra или удаление правил снимает блокировку.",
          "After activation, intercepted TCP and UDP are blocked during outages. This includes direct websites on inspected ports in hybrid mode. Stopping Veyra or removing its rules releases the block.",
        ) : t(
          "При сбое трафик пойдёт напрямую до восстановления прокси. Отключение LAN оставит только локальный SOCKS.",
          "Traffic goes direct during outages. Disabling LAN leaves only local SOCKS.",
        )}
      </span>
      <label>
        {t("Профиль автовыбора", "Selection profile")}
        <select
          value={options.profile ?? 0}
          disabled={saving || !options.stable}
          onChange={(e) => set({ ...options, profile: Number(e.target.value) })}
        >
          {profiles.map((label, i) => (
            <option key={i} value={i} disabled={i === 4 && mode !== "prefer"}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <small>
        {
          [
            t(
              "Учитывает задержку, разброс и ошибки.",
              "Balances delay, jitter and errors.",
            ),
            t("Высокий штраф за скачки задержки.", "Penalizes latency spikes."),
            t(
              "Ошибки важнее разброса задержки. Скорость загрузки не измеряется.",
              "Prioritizes fewer errors over jitter. No throughput test.",
            ),
            t("Максимальный штраф за ошибки.", "Highest penalty for failures."),
            t(
              "Усиливает приоритет избранных при включённом предпочтении.",
              "Increases the bonus when Prefer favorites is active.",
            ),
            t("Настройте веса ниже.", "Adjust weights below."),
          ][options.profile ?? 0]
        }
      </small>
      {options.profile === 5 &&
        (["jitter", "loss"] as const).map((k) => (
          <label key={k}>
            {k === "jitter"
              ? t("Вес разброса, %", "Jitter weight, %")
              : t("Штраф за потери, мс", "Loss penalty, ms")}
            <select
              value={options[k]}
              disabled={saving || !options.stable}
              onChange={(e) => set({ ...options, [k]: Number(e.target.value) })}
            >
              {(k === "jitter"
                ? [0, 25, 50, 100, 150, 200]
                : [300, 600, 1000, 1800, 3000]
              ).map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
        ))}
      {(
        [
          [
            "parallel",
            t("Одновременные проверки", "Parallel checks"),
            [1, 3, 5, 10, 0],
          ],
          [
            "interval",
            t("Интервал проверок LAN, с", "LAN check interval, seconds"),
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
          [
            "health_minutes",
            t("Проверка групп Xray, мин", "Xray group checks, min"),
            [1, 3, 5, 10],
          ],
          [
            "sweep_minutes",
            t(
              "Пауза между проверками избранного и пула, мин",
              "Pause between favorite and pool checks, min",
            ),
            [1, 3, 5, 10],
          ],
          [
            "probe_timeout",
            t(
              "Таймаут фонового запроса, с",
              "Background request timeout, seconds",
            ),
            [2, 4, 6, 8],
          ],
          [
            "switch_percent",
            t("Порог смены сервера, %", "Switch threshold, %"),
            [5, 10, 15, 20, 25, 30],
          ],
          [
            "hold_minutes",
            t("Удержание доступного сервера, мин", "Healthy server hold, min"),
            [1, 5, 10, 15, 30],
          ],
        ] as const
      ).map(([key, title, values]) => (
        <label key={key}>
          {title}
          <select
            disabled={
              saving ||
              (["failures", "interval"].includes(key) && !options.lan) ||
              (["probe_timeout", "hold_minutes", "switch_percent"].includes(key) &&
                !options.stable)
            }
            value={options[key]}
            onChange={(e) => set({ ...options, [key]: Number(e.target.value) })}
          >
            {values.map((v) => (
              <option key={v} value={v}>
                {v || t("Авто · по 5", "Auto · batches of 5")}
              </option>
            ))}
          </select>
        </label>
      ))}
      <span>
        {t(
          "Xray проверяет группы для переключения на резерв. Избранное проверяется и при ручном выборе. Таймаут и удержание относятся к стабильному автовыбору общего пула. Для смены сервера один и тот же узел должен дважды подряд улучшить оценку на выбранный процент и минимум на 5 мс. Две ошибки подряд отменяют ожидание.",
          "Xray checks groups for failover. Favorites are also checked when pinned. Timeout and hold apply to stable selection in the default pool. The same candidate must improve the score by the chosen percentage and at least 5 ms twice in a row. Two consecutive failures bypass the wait.",
        )}
      </span>
      <h2>{t("Интерфейс", "Interface")}</h2>
      <label>
        {t("Язык Veyra", "Veyra language")}
        <select value={language} disabled={saving} onChange={(e) => changeLanguage(e.target.value)}>
          <option value="auto">{t("Как в LuCI", "Follow LuCI")}</option>
          <option value="ru">Русский</option>
          <option value="en">English</option>
        </select>
      </label>
      <span>{t("Только в этом браузере.", "Only in this browser.")}</span>
      <h2>{t("Лимиты роутера", "Router limits")}</h2>
      <span>
        {t("Свободно ОЗУ", "Available RAM")} · {available ?? "—"} / {total ?? "—"} MiB.
        {" "}{t("Свободно на разделе каталога", "Free on catalog filesystem")} · {storage ?? "—"} MiB.
      </span>
      <label>
        {t("Профиль ресурсов", "Resource profile")}
        <select disabled={saving} value={active} onChange={(e) => set({ ...options, ...presets[Number(e.target.value)].values })}>
          <option value={-1} disabled>{t("Свои лимиты", "Custom limits")}</option>
          {presets.map(({ title }, i) => <option key={i} value={i}>
            {title}{recommended === i ? t(" · рекомендуем", " · suggested") : ""}
          </option>)}
        </select>
      </label>
      <span>
        {t("Полный профиль даёт 10 параллельных проверок, 12 замеров на сервер и 500 событий. В производительном режиме хранится только 5 замеров на сервер и 50 событий.",
          "Full allows 10 parallel checks, 12 samples per server and 500 events. Performance keeps only 5 samples per server and 50 events.")}{" "}
        {t(
          "При остатке менее 32 МиБ рост списков и Auto Detect приостанавливается. Снижение лимитов сохраняет существующие правила. История сокращается при следующей записи.",
          "Below 32 MiB, new rules and detections are paused. Lower limits keep existing rules. History shrinks on the next write.",
        )}
      </span>
      {([
        ["list_limit", t("Количество списков", "Route lists"), 256],
        ["rule_limit", t("Записи во всех списках и вручную", "List and manual entries"), 100000],
        ["detect_limit", t("Домены Auto Detect", "Auto Detect domains"), 2000],
        ["event_limit", t("События Auto Detect", "Auto Detect events"), 500],
        ["probe_history", t("Замеры на сервер", "Samples per server"), 12],
      ] as const).map(([key,title,max]) => (
        <label key={key}>
          {title}
          <input type="number" required min={key === "probe_history" ? 5 : 1}
            max={max} disabled={saving} value={options[key] ?? max}
            onChange={(e) => set({ ...options, [key]: e.target.value === "" ? "" : Number(e.target.value) })} />
        </label>
      ))}
      {options.trace && (
        <small>
          {t(
            "За последнюю минуту администратор видит до 256 решений Xray по домену или IP. Для совместимых TCP-туннелей Xray использует дополнительный обработчик freedom, чтобы определить интерфейс. Прервать можно только отдельное прямое TCP-соединение. В памяти остаются хеши адресов, имена интерфейсов и идентификаторы сокетов. Auto Detect включается отдельно.",
            "Administrators can look up up to 256 Xray decisions from the last minute by domain or IP. Xray uses an extra freedom dialer to identify the interface for supported TCP tunnels. Only individual direct TCP connections can be reset. Memory holds address hashes, interface names and socket identifiers. Auto Detect is independent.",
          )}
        </small>
      )}
      {options.detect && (
        <span>
          {t(
            "После перезапуска Veyra проверяет публичный домен при ошибке прямого TCP 443. Для сравнения отправляет HTTPS-запросы без cookies напрямую и через прокси. Для app.devin.ai также проверяется региональный отказ 403. События с именами доменов хранятся в ОЗУ. Правила для всей LAN сохраняются при перезапуске ядра до перезагрузки роутера или отключения Auto Detect.",
            "After restart, Veyra tests public hosts after direct TCP 443 failures. It sends cookie-free HTTPS probes directly and via proxy. For app.devin.ai it also checks regional 403 responses. Events with hostnames are kept in RAM. LAN rules survive core restarts until router reboot or Auto Detect is disabled.",
          )}
        </span>
      )}
      {options.hybrid && (
        <span>
          {t(
            "Xray проверяет TCP 80, 443, 8080, 8081, 8443 и UDP 443, 8443. На других портах для прокси нужен IP или правило устройства. Блокировки доменов и GeoIP возвращают полную проверку.",
            "Xray inspects TCP 80, 443, 8080, 8081, 8443 and UDP 443, 8443. Other ports require an IP or device rule. Domain blocks and GeoIP restore full inspection.",
          )}
        </span>
      )}
      </>}
      <button className="accent" disabled={saving || !options.iface}>
        {t("Сохранить настройки", "Save settings")}
      </button>
      <span aria-live="polite">{message}</span>
    </form>
  );
}
