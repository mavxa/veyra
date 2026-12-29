import { useState } from "react";
import { t } from "./lang";
type Match = {
  geoUnknown?: boolean;
  rule: number;
  kind: string;
  value: string;
  tag: string;
  group?: string;
  shadowed?: Match[];
  strategy?: string;
  resolved?: string;
  reserve?: boolean;
  candidates?: string[];
  count?: number;
};
export type Inspection = {
  aliases?: { name: string; saved: Match; active?: Match }[] | null;
  comparison?: { direct: string; proxy: string };
  active?: Match;
  saved?: Match;
};
export function Inspector({
  targetRef,
  nodes,
  active,
  lan,
}: {
  targetRef: React.Ref<HTMLInputElement>;
  nodes: { id: string; name: string }[];
  active?: string;
  lan: boolean;
}) {
  const [result, set] = useState<Inspection | null>(),
    [busy, wait] = useState(false);
  const describe = (m: Match, live: boolean) => {
    const tag = m.resolved ?? m.tag;
    const pool = m.candidates?.map(
      (id) =>
        nodes.find((n) => n.id === id)?.name ??
        t("Вне каталога", "Outside catalog"),
    );
    let via = t("Прокси", "Proxy");
    if (tag === "direct") via = t("Напрямую", "Direct");
    else if (tag === "block") via = t("Блокировка", "Blocked");
    else if (tag === "auto")
      via =
        t("Автовыбор", "Automatic") + (live && active ? " · " + active : "");
    else if (tag.startsWith("iface-"))
      via = t("Интерфейс", "Interface") + " · " + tag.slice(6);
    else if (tag.startsWith("node-"))
      via =
        nodes.find((n) => "node-" + n.id === tag)?.name ??
        t("Вне каталога", "Outside catalog");
    else if (pool?.length) {
      const extra = (m.count ?? 0) - pool.length;
      via = pool.join(", ") + (extra > 0 ? " +" + extra : "");
    } else if (m.strategy === "roundRobin")
      via = t(
        "По кругу · выбор для каждого соединения",
        "Round robin · per connection",
      );
    else if (m.strategy === "random")
      via = t(
        "Случайный выбор для каждого соединения",
        "Random per connection",
      );
    else if (m.strategy)
      via = t("Выбор Xray недоступен", "Xray selection unavailable");
    return (
      <span>
        #{m.rule} · {m.value || t("По умолчанию", "Default")} →{" "}
        {m.group && m.group + " · "}
        {m.reserve && t("Резерв · ", "Reserve · ")}
        {pool?.length ? t("Кандидаты Xray · ", "Xray candidates · ") : ""}
        {via}
      </span>
    );
  };
  const decision = (match: Match, live: boolean) => (
    <>
      {match.geoUnknown ? (
        <small>
          {t(
            "Маршрут зависит от базы GeoIP или GeoSite. Симулятор не проверяет её содержимое.",
            "Result depends on GeoIP or GeoSite. The inspector does not expand database entries.",
          )}
        </small>
      ) : (
        describe(match, live)
      )}
      {!!match.shadowed?.length && (
        <details>
          <summary>
            {t("Перекрытые правила", "Shadowed rules")} ·{" "}
            {match.shadowed.length}
          </summary>
          {match.shadowed.map((rule) => (
            <div key={rule.rule}>{describe(rule, false)}</div>
          ))}
        </details>
      )}
    </>
  );
  return (
    <form
      className="inspector"
      onChange={() => set(undefined)}
      onSubmit={async (e) => {
        e.preventDefault();
        const args = Object.fromEntries(new FormData(e.currentTarget));
        const mode = (e.nativeEvent as SubmitEvent).submitter?.getAttribute(
          "value",
        );
        const compare = mode === "compare";
        set(undefined);
        wait(true);
        try {
          const r = await window.veyraRequest!(
            compare ? "compare" : "inspect",
            compare
              ? { target: args.target }
              : { ...args, dns: mode === "dns" },
          );
          set(r.saved || r.comparison ? r : null);
        } catch {
          set(null);
        } finally {
          wait(false);
        }
      }}
    >
      <h3>{t("Проверка маршрута", "Route inspector")}</h3>
      <small>
        {t(
          "Расчёт по правилам Xray без DNS и сетевого запроса. Для домена и IP проверьте оба значения отдельно.",
          "Xray rule simulation without DNS or network requests. Check the hostname and IP separately.",
        )}
      </small>
      <input
        required
        disabled={busy}
        ref={targetRef}
        name="target"
        aria-label={t("Домен или IP", "Domain or IP")}
        placeholder="example.org"
      />
      <input
        disabled={busy}
        name="device"
        aria-label={t("IP устройства", "Device IP")}
        placeholder={t("IP устройства · необязательно", "Device IP · optional")}
      />
      <button disabled={busy} className="accent">
        {t("Проверить маршрут", "Check route")}
      </button>
      <button value="dns" disabled={busy}>
        {t("Проверить с DNS", "Check with DNS")}
      </button>
      <small>
        {t(
          "Запрашивает A-запись через DNS роутера. Правила псевдонимов показаны для справки и не меняют маршрут исходного домена.",
          "Queries the router DNS for an A record. Alias matches are informational and do not change the original route.",
        )}
      </small>
      <details>
        <summary>
          {t("Сравнить доступность HTTPS", "Compare HTTPS reachability")}
        </summary>
        <p>
          {t(
            "Только публичный домен. Роутер отправит HEAD / напрямую и через локальный SOCKS Xray без cookies, даже если на устройстве действует другое правило. Адрес устройства не используется. Ответ 403 сам по себе не доказывает блокировку.",
            "Public hostname only. The router sends HEAD / directly and via local Xray SOCKS without cookies, regardless of device rules. HTTP 403 alone does not prove a block.",
          )}
        </p>
        <button value="compare" disabled={busy}>
          {t("Сравнить HTTPS", "Compare HTTPS")}
        </button>
        {result?.comparison && (
          <output>
            <b>{t("Напрямую", "Direct")}</b>
            {result.comparison.direct}
            <b>Xray SOCKS</b>
            {result.comparison.proxy}
          </output>
        )}
      </details>
      {result === null && (
        <p role="alert">
          {t(
            "Проверьте адрес и доступность службы.",
            "Check the address and service status.",
          )}
        </p>
      )}
      {result?.saved && (
        <output>
          <b>{t("Сохранено", "Saved")}</b>
          {decision(result.saved, false)}
          <b>{t("Запущено", "Running")}</b>
          {result.active ? decision(result.active, true) : "—"}
          {result.aliases !== undefined && (
            <>
              <b>{t("Цепочка CNAME", "CNAME chain")}</b>
              {result.aliases === null
                ? t(
                    "DNS недоступен или цепочка некорректна. Укажите публичный домен.",
                    "DNS unavailable or invalid chain. Enter a public hostname.",
                  )
                : result.aliases.length === 0
                  ? t(
                      "В ответе DNS нет псевдонимов",
                      "No aliases in DNS response",
                    )
                  : result.aliases.map((row, i) => (
                      <section className="aliasRule" key={row.name}>
                        <strong>
                          {i + 1}. {row.name}
                        </strong>
                        <small>{t("Сохранено", "Saved")}</small>
                        {decision(row.saved, false)}
                        <small>{t("Запущено", "Running")}</small>
                        {row.active ? decision(row.active, false) : "—"}
                      </section>
                    ))}
            </>
          )}
          {!lan && (
            <small>
              {t("Перехват LAN не подтверждён", "LAN interception unconfirmed")}
            </small>
          )}
        </output>
      )}
    </form>
  );
}
