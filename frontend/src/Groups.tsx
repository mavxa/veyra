import { useState } from "react";
import { t } from "./lang";
export type Group = {
  name: string;
  strategy: string;
  resolver?: string;
  reserve?: string;
  members: string[];
  lists: string[];
};
export type Member = {
  id: string;
  name: string;
  enabled: boolean;
  source: string;
};
type Props = {
  groups: Group[];
  change: (g: Group[]) => void;
  servers: Member[];
  lists: string[];
  pinned: boolean;
};
const toggle = (a: string[], v: string) =>
  a.includes(v) ? a.filter((x) => x !== v) : [...a, v];
export function Groups({ groups, change, servers, lists, pinned }: Props) {
  const [queries, search] = useState<Record<number, string>>({});
  function move(i: number, to: number) {
    const next = [...groups];
    const filters = groups.map((_, j) => queries[j] ?? "");
    const [group] = next.splice(i, 1);
    const [filter] = filters.splice(i, 1);
    if (to >= 0) {
      next.splice(to, 0, group);
      filters.splice(to, 0, filter);
    }
    search({ ...filters });
    change(next);
  }
  const choices = [
    ...new Map(servers.filter((n) => n.enabled).map((n) => [n.id, n])).values(),
  ];
  return (
    <section className="groups">
      <h2>{t("Группы серверов", "Server groups")}</h2>
      <p>
        {t(
          "Правила устройств выше групп. При совпадении нескольких групп сработает первая. Остальные списки используют общий сервер.",
          "Device rules take precedence. First matching group wins. Other lists use the default server.",
        )}
      </p>
      {pinned && (
        <p role="alert">
          {t(
            "Закреплённый сервер заменяет все группы. Верните автовыбор для их активации.",
            "A pinned server overrides groups. Return to automatic selection to activate them.",
          )}
        </p>
      )}
      {groups.map((g, i) => {
        const owners = groups.filter((v) => v.reserve === g.name);
        const patch = (p: Partial<Group>) =>
          change(groups.map((v, j) => (i === j ? { ...v, ...p } : v)));
        const missing = g.members.filter(
          (id) => !choices.some((n) => n.id === id),
        );
        return (
          <details key={i} open className="routeFile">
            <summary>
              {i + 1}. {g.name || t("Новая группа", "New group")} ·{" "}
              {g.members.length - missing.length}/{g.members.length}
            </summary>
            <label>
              {t("Название группы", "Group name")}
              <input
                required
                readOnly={owners.length > 0}
                maxLength={48}
                value={g.name}
                onChange={(e) => patch({ name: e.target.value })}
              />
            </label>
            <label>
              {t("Балансировка", "Balancing")}
              <select
                value={g.strategy}
                onChange={(e) => patch({ strategy: e.target.value })}
              >
                <option value="leastPing">
                  {t("Минимальная задержка", "Lowest latency")}
                </option>
                <option value="leastLoad">
                  {t("Два лучших по задержке", "Two lowest latencies")}
                </option>
                <option value="roundRobin">
                  {t("По кругу", "Round robin")}
                </option>
                <option value="random">{t("Случайный выбор", "Random")}</option>
              </select>
            </label>
            <label>
              {t("DNS для доменов группы", "Group domain DNS")}
              <select value={g.resolver ?? ""} onChange={(e) => patch({ resolver: e.target.value || undefined })}>
                <option value="">{t("Общий DNS", "Default DNS")}</option>
                <option value="cloudflare-doh">Cloudflare · DoH</option>
                <option value="cloudflare-dot">Cloudflare · DoT</option>
                <option value="google-doh">Google · DoH</option>
                <option value="google-dot">Google · DoT</option>
              </select>
            </label>
            {g.resolver && <small>{t(
              "Для локального DNS Veyra после перезапуска. Действует на всю сеть. Списки устройств, интерфейсов, GeoSite и IP пропускаются.",
              "For Veyra local DNS after restart. Network-wide. Device, interface, GeoSite and IP rules are skipped.",
            )}</small>}
            {g.strategy === "leastLoad" && (
              <small>
                {t(
                  "Для каждого нового соединения Xray случайно выбирает один из двух самых быстрых доступных серверов. Если доступен один, используется он.",
                  "For each new connection Xray randomly picks one of the two fastest available servers, or the only available one.",
                )}
              </small>
            )}
            {owners.length ? (
              <p>
                {t("Резерв для", "Reserve for")}{" "}
                {owners.map((v) => v.name).join(", ")}.{" "}
                {t(
                  "Для переименования или удаления сначала отвяжите группу.",
                  "Unlink before renaming or deleting.",
                )}
              </p>
            ) : (
              <label>
                {t("Резервная группа", "Reserve group")}
                <select
                  value={g.reserve ?? ""}
                  onChange={(e) =>
                    patch({ reserve: e.target.value || undefined })
                  }
                >
                  <option value="">{t("Без резерва", "No reserve")}</option>
                  {groups.map((v, j) =>
                    i !== j && v.name.trim() && !v.reserve ? (
                      <option key={j} value={v.name}>
                        {v.name}
                      </option>
                    ) : null,
                  )}
                </select>
                <small>
                  {t(
                    "Создайте вторую группу для переключения при отказе всех основных серверов. Резерву свои списки не нужны.",
                    "Create a second group for when all primary servers fail. A reserve needs no lists of its own.",
                  )}
                </small>
              </label>
            )}
            <h3>{t("Списки", "Lists")}</h3>
            {lists.map((name) => (
              <label key={name}>
                <input
                  type="checkbox"
                  checked={g.lists.includes(name)}
                  disabled={groups.some(
                    (v, j) => j !== i && v.lists.includes(name),
                  )}
                  onChange={() => patch({ lists: toggle(g.lists, name) })}
                />
                {name}
              </label>
            ))}
            <h3>{t("Серверы", "Servers")}</h3>
            <input
              type="search"
              aria-label={t("Поиск в группе", "Search group")}
              placeholder={t("Название или источник", "Name or source")}
              value={queries[i] ?? ""}
              onChange={(e) => search({ ...queries, [i]: e.target.value })}
            />
            <div className="members">
              {choices
                .filter((n) =>
                  (n.name + " " + n.source)
                    .toLowerCase()
                    .includes((queries[i] ?? "").trim().toLowerCase()),
                )
                .map((n) => (
                  <label key={n.id}>
                    <input
                      type="checkbox"
                      checked={g.members.includes(n.id)}
                      onChange={() =>
                        patch({ members: toggle(g.members, n.id) })
                      }
                    />
                    {n.name} ·{" "}
                    {n.source === "@manual"
                      ? t("Мои ключи", "My keys")
                      : n.source}
                  </label>
                ))}
            </div>
            {missing.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  patch({
                    members: g.members.filter((id) => !missing.includes(id)),
                  })
                }
              >
                {t("Убрать недоступные", "Remove unavailable")} ·{" "}
                {missing.length}
              </button>
            )}
            {(!g.members.length || (!owners.length && !g.lists.length)) && (
              <p>
                {owners.length
                  ? t("Выберите сервер.", "Select a server.")
                  : t(
                      "Выберите список и сервер.",
                      "Select a list and a server.",
                    )}
              </p>
            )}
            {missing.length > 0 && missing.length === g.members.length && (
              <p role="alert">
                {g.reserve
                  ? t(
                      "Нет доступных серверов. Резерв",
                      "No available members. Reserve",
                    ) +
                    " · " +
                    g.reserve
                  : t(
                      "Нет доступных серверов. Xray заблокирует трафик группы.",
                      "No available members. Xray will block group traffic.",
                    )}
              </p>
            )}
            {groups.length > 1 && (
              <div>
                <button
                  type="button"
                  disabled={i === 0}
                  onClick={() => move(i, i - 1)}
                >
                  {t("↑ Поднять приоритет", "↑ Move up")}
                </button>{" "}
                <button
                  type="button"
                  disabled={i === groups.length - 1}
                  onClick={() => move(i, i + 1)}
                >
                  {t("↓ Снизить приоритет", "↓ Move down")}
                </button>
              </div>
            )}
            <button
              type="button"
              disabled={owners.length > 0}
              onClick={() => move(i, -1)}
            >
              {t("Убрать группу", "Remove group")}
            </button>
          </details>
        );
      })}
      <button
        type="button"
        disabled={!lists.length || groups.length >= 32}
        onClick={() => {
          search({});
          change([
            ...groups,
            { name: "", strategy: "leastPing", members: [], lists: [] },
          ]);
        }}
      >
        {t("Добавить группу", "Add group")}
      </button>
      {!lists.length && (
        <small>
          {t(
            "Нужен список без привязки к интерфейсу.",
            "A list without an interface binding is required.",
          )}
        </small>
      )}
    </section>
  );
}
