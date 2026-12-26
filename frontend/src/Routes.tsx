import { useState } from "react";
import { t } from "./lang";
const fields = {
  proxy: t("Через прокси · домены и поддомены", "Proxy domains and subdomains"),
  networks: t(
    "Через прокси · IP и подсети CIDR",
    "Proxy IP addresses and CIDRs",
  ),
  direct: t("Напрямую · домены", "Direct domains"),
  block: t("Блокировать · домены", "Blocked domains"),
  bypass_devices: t(
    "Всегда напрямую · IPv4 устройств",
    "Always direct · device IPv4",
  ),
  proxy_devices: t(
    "Весь трафик через прокси · IPv4 устройств",
    "Always proxy · device IPv4",
  ),
};
type Field = keyof typeof fields;
export type Rules = Partial<Record<Field, string[]>>;
declare global {
  interface Window {
    veyra_importlists?: () => Promise<Rules & { error?: string }>;
    veyra_exitinfo?: () => Promise<{ ip?: string; loc?: string }>;
  }
}
export function Routes({
  routes,
  save,
}: {
  routes: Rules;
  save: (r: Rules) => void;
}) {
  const [pending, set] = useState(false),
    [message, note] = useState("");
  const keys = Object.keys(fields) as Field[];
  const [draft, edit] = useState(
    () =>
      Object.fromEntries(
        keys.map((k) => [k, (routes[k] ?? []).join("\n")]),
      ) as Record<Field, string>,
  );
  const parse = (s: string) => s.split(/[,\s]+/).filter(Boolean);
  async function load() {
    set(true);
    try {
      const lists = await window.veyra_importlists!();
      if (!lists.proxy || !lists.networks) throw Error();
      edit((old) => ({
        ...old,
        ...Object.fromEntries(
          (["proxy", "networks"] as const).map((k) => [
            k,
            [...new Set([...parse(old[k]), ...lists[k]!])].join("\n"),
          ]),
        ),
      }));
      note(
        t(
          "Списки добавлены в черновик. Проверьте и сохраните.",
          "Lists merged into draft. Review and save.",
        ),
      );
    } catch {
      note(
        t(
          "Импорт не удался. Проверьте Podkop и доступ к спискам.",
          "Import failed. Check Podkop and list access.",
        ),
      );
    } finally {
      set(false);
    }
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save(
          Object.fromEntries(
            keys.map((k) => [k, [...new Set(parse(draft[k]))]]),
          ),
        );
      }}
    >
      <h2>{t("Выборочная маршрутизация", "Selective routing")}</h2>
      <p>
        {t(
          "По умолчанию LAN идёт напрямую. Сначала действуют блокировки и прямые домены, затем правила устройств и списки прокси. Закрепите адреса устройств в DHCP. Локальный SOCKS использует прокси.",
          "LAN defaults to direct. Blocks and direct domains take priority, then device rules and proxy lists. Reserve device IPs in DHCP. Local SOCKS uses the proxy.",
        )}
      </p>
      {window.veyra_importlists && (
        <button type="button" disabled={pending} onClick={load}>
          {pending
            ? t("Загрузка…", "Loading…")
            : t("Импорт из Podkop · main", "Import Podkop · main")}
        </button>
      )}
      <span aria-live="polite">{message}</span>
      {keys.map((k) => (
        <label key={k}>
          {fields[k]}
          <span>{parse(draft[k]).length}</span>
          <textarea
            aria-label={fields[k]}
            spellCheck={false}
            disabled={pending}
            value={draft[k]}
            onChange={(e) => edit({ ...draft, [k]: e.target.value })}
          />
        </label>
      ))}
      <button disabled={pending} className="accent">
        {t("Сохранить маршруты", "Save routes")}
      </button>
    </form>
  );
}
