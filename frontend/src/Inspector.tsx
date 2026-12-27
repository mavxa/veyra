import { useState } from "react";
import { t } from "./lang";
type Match = {
  rule: number;
  kind: string;
  value: string;
  tag: string;
  group?: string;
};
export type Inspection = { active?: Match; saved?: Match };
export function Inspector({
  nodes,
  active,
  lan,
}: {
  nodes: { id: string; name: string }[];
  active?: string;
  lan: boolean;
}) {
  const [result, set] = useState<Inspection | null>(),
    [busy, wait] = useState(false);
  const describe = (m: Match, live: boolean) => {
    const name = nodes.find((n) => "node-" + n.id === m.tag)?.name;
    const via =
      m.tag === "direct"
        ? t("Напрямую", "Direct")
        : m.tag === "block"
          ? t("Блокировка", "Blocked")
          : m.tag === "auto"
            ? t("Автовыбор", "Automatic") +
              (live && active ? " · " + active : "")
            : (name ?? t("Прокси", "Proxy"));
    return (
      <span>
        #{m.rule} · {m.value || t("По умолчанию", "Default")} →{" "}
        {m.group && m.group + " · "}
        {via}
      </span>
    );
  };
  return (
    <form
      className="inspector"
      onChange={() => set(undefined)}
      onSubmit={async (e) => {
        e.preventDefault();
        const args = Object.fromEntries(new FormData(e.currentTarget));
        wait(true);
        try {
          const r = await window.veyraRequest!("inspect", args);
          set(r.saved ? r : null);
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
          {describe(result.saved, false)}
          <b>{t("Запущено", "Running")}</b>
          {result.active ? describe(result.active, true) : "—"}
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
