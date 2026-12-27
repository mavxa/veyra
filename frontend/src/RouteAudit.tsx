import { useState } from "react";
import { audit } from "./audit";
import { t } from "./lang";
import type { Rules } from "./Routes";

export function RouteAudit({
  rules,
  pinned,
}: {
  rules: Rules;
  pinned: boolean;
}) {
  const [snapshot, set] = useState<{
    rules: Rules;
    pinned: boolean;
    report: ReturnType<typeof audit>;
  }>();
  const [page, go] = useState(0);
  const report =
    snapshot?.rules === rules && snapshot.pinned === pinned
      ? snapshot.report
      : undefined;
  const findings = report?.findings ?? [];
  const labels = [
    t("Блокировка", "Block"),
    t("Напрямую", "Direct"),
    ...(pinned ? [] : (rules.groups ?? [])).map(
      (g) => g.name || t("Новая группа", "New group"),
    ),
    t("Общий прокси", "Default proxy"),
  ];
  const source = (e: (typeof findings)[number]["first"]) =>
    [e.value, e.file, labels[e.rank]].filter(Boolean).join(" · ");
  const limit = 10;
  const start = page * limit;
  return (
    <section className="groups routeFile">
      <button
        type="button"
        onClick={() => {
          go(0);
          set({ rules, pinned, report: audit(rules, pinned) });
        }}
      >
        {t("Проверить пересечения", "Check overlaps")}
      </button>
      {!report ? (
        <small>
          {t(
            "Проверка черновика без сохранения. Выключенные списки пропускаются.",
            "Checks the draft without saving. Disabled lists are skipped.",
          )}
        </small>
      ) : (
        <>
          <strong aria-live="polite">
            {t("Пересечения", "Overlaps")} ·{" "}
            {findings.filter((f) => f.kind !== "duplicate").length}
            {" · "}
            {t("Повторы", "Duplicates")} ·{" "}
            {findings.filter((f) => f.kind === "duplicate").length}
          </strong>
          {report.invalid.length > 0 && (
            <p role="alert">
              {t("Проверьте формат", "Check format")} · {report.invalid.length}{" "}
              · {report.invalid.slice(0, 5).join(", ")}
            </p>
          )}
          {pinned && (
            <small>
              {t(
                "Сервер закреплён. Группы не участвуют.",
                "Pinned server. Group assignments are ignored.",
              )}
            </small>
          )}
          {findings.length > 0 && (
            <small>
              {t(
                "Первая строка действует в области пересечения. Повторы ведут по одному маршруту.",
                "The first row wins where the rules overlap. Duplicates use the same route.",
              )}
            </small>
          )}
          {findings
            .slice(start, start + limit)
            .map(({ kind, first, second }, i) => (
              <div className="auditPair" key={i}>
                {kind === "device" ? (
                  <b>
                    {t(
                      "Устройство в двух списках. Оставьте один маршрут.",
                      "Device in both lists. Choose one route.",
                    )}
                  </b>
                ) : (
                  <b>
                    {kind === "duplicate"
                      ? t("Повтор", "Duplicate")
                      : t("Пересечение", "Overlap")}
                  </b>
                )}
                <div>{source(first)}</div>
                <div>{source(second)}</div>
              </div>
            ))}
          {findings.length > limit && (
            <div>
              <button
                type="button"
                disabled={!page}
                onClick={() => go(page - 1)}
              >
                {t("Назад", "Previous")}
              </button>{" "}
              {page + 1} / {Math.ceil(findings.length / limit)}{" "}
              <button
                type="button"
                disabled={start + limit >= findings.length}
                onClick={() => go(page + 1)}
              >
                {t("Далее", "Next")}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
