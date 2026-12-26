import { useRef, useState } from "react";
declare global {
  interface Window {
    veyraProbe?: (id: string) => Promise<{ ms?: number; error?: string }>;
  }
}
export function useLatency() {
  const [results, set] = useState<Record<string, number | string>>({}),
    [current, show] = useState(""),
    [progress, report] = useState("");
  const stop = useRef(false);
  async function check(ids: string[]) {
    if (!window.veyraProbe || current) return;
    stop.current = false;
    const unique = [...new Set(ids)];
    let done = 0;
    for (const id of unique) {
      if (stop.current) break;
      show(id);
      report(done + " / " + unique.length);
      try {
        const r = await window.veyraProbe(id);
        const value =
          r.ms ??
          (r.error === "timeout"
            ? "Нет ответа"
            : r.error === "inactive"
              ? "Не применён"
              : "Ошибка");
        set((prev) => ({ ...prev, [id]: value }));
      } catch {
        set((prev) => ({ ...prev, [id]: "Ошибка RPC" }));
      }
      done++;
    }
    show("");
    report(
      (stop.current ? "Остановлено" : "Проверено") +
        " " +
        done +
        " / " +
        unique.length,
    );
  }
  return {
    results,
    current,
    progress,
    check,
    cancel: () => {
      stop.current = true;
    },
  };
}
