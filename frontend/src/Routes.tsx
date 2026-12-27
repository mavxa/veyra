import { Groups, type Group, type Member } from "./Groups";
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
type List = { name: string; proxy: string[]; networks: string[] };
export type Rules = Partial<Record<Field, string[]>> & {
  lists?: List[];
  groups?: Group[];
};
declare global {
  interface Window {
    veyra_importlists?: () => Promise<Rules & { error?: string }>;
    veyra_exitinfo?: () => Promise<{ ip?: string; loc?: string }>;
  }
}
export function Routes({
  routes,
  servers,
  pinned,
  save,
}: {
  routes: Rules;
  servers: Member[];
  pinned: boolean;
  save: (r: Rules) => void;
}) {
  const [pending, set] = useState(false),
    [message, note] = useState("");
  const [groups, change] = useState<Group[]>(routes.groups ?? []);
  const [files, update] = useState<List[]>(routes.lists ?? []);
  async function upload(file: File) {
    set(true);
    note("");
    try {
      if (file.size > 131072) throw Error();
      const lines = (await file.text())
        .split(/\r?\n/)
        .map((s) => s.split("#")[0].trim())
        .filter((s) => s && !s.startsWith("//"))
        .join(" ");
      const items = [
        ...new Set(
          parse(lines).map((s) => s.toLowerCase().replace(/^\*\./, "")),
        ),
      ];
      if (
        !items.length ||
        file.name.length > 150 ||
        files.some((f) => f.name === file.name)
      )
        throw Error();
      const entry: List = { name: file.name, proxy: [], networks: [] };
      for (const s of items) {
        if (s.includes(":") || /^\d+(\.\d+){3}(\/\d+)?$/.test(s))
          entry.networks.push(s);
        else if (/^[a-z0-9._-]+$/.test(s)) entry.proxy.push(s);
        else throw Error();
      }
      update([...files, entry]);
      note(t("Файл добавлен в черновик.", "File added to draft."));
    } catch {
      note(
        t(
          "Проверьте формат, размер и уникальность имени файла.",
          "Check format, size and unique filename.",
        ),
      );
    } finally {
      set(false);
    }
  }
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
      if (lists.lists)
        update((old) => [
          ...old.filter((f) => !lists.lists!.some((l) => l.name === f.name)),
          ...lists.lists!,
        ]);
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
        const next = {
          ...Object.fromEntries(
            keys.map((k) => [k, [...new Set(parse(draft[k]))]]),
          ),
          lists: files,
          groups,
        };
        if (
          new TextEncoder().encode(
            JSON.stringify({ action: "routes", routes: next }),
          ).length > 131072
        ) {
          note(t("Правила превышают лимит 128 КиБ.", "Rules exceed 128 KiB."));
          return;
        }
        save(next);
      }}
    >
      <h2>{t("Выборочная маршрутизация", "Selective routing")}</h2>
      <p>
        {t(
          "По умолчанию LAN идёт напрямую. Сначала действуют блокировки и прямые домены, затем правила устройств и списки прокси. Закрепите адреса устройств в DHCP. Локальный SOCKS использует прокси.",
          "LAN defaults to direct. Blocks and direct domains take priority, then device rules and proxy lists. Reserve device IPs in DHCP. Local SOCKS uses the proxy.",
        )}
      </p>
      <h2>{t("Списки через прокси", "Proxy lists")}</h2>
      <span>
        {t(
          "TXT · домены, IP и CIDR по одному на строку. Лимит всех правил 128 КиБ.",
          "TXT · one domain, IP or CIDR per line. All rules combined up to 128 KiB.",
        )}
      </span>
      <input
        type="file"
        aria-label={t("Добавить файл", "Add file")}
        disabled={pending}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void upload(f);
        }}
      />
      {files.map((f) => (
        <details key={f.name} className="routeFile">
          <summary>
            {f.name} · {f.proxy.length} {t("доменов", "domains")} ·{" "}
            {f.networks.length} IP
          </summary>
          <textarea
            readOnly
            aria-label={f.name}
            value={[...f.proxy, ...f.networks].join("\n")}
          />
          <button
            type="button"
            disabled={pending || groups.some((g) => g.lists.includes(f.name))}
            onClick={() => update(files.filter((item) => item !== f))}
          >
            {t("Убрать из черновика", "Remove from draft")}
          </button>
        </details>
      ))}
      {window.veyra_importlists && (
        <button type="button" disabled={pending} onClick={load}>
          {pending
            ? t("Загрузка…", "Loading…")
            : t("Импорт из Podkop · main", "Import Podkop · main")}
        </button>
      )}
      <span aria-live="polite">{message}</span>
      <Groups
        groups={groups}
        change={change}
        servers={servers}
        pinned={pinned}
        lists={files.map((f) => f.name)}
      />
      <h2>{t("Мои правила", "My rules")}</h2>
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
