import { t } from "./lang";
import { read, save, ttl } from "./history";
import { useRef, useState } from "react";
declare global {
  interface Window {
    veyraProbe?: (
      id: string,
    ) => Promise<{
      ms?: number;
      error?: string;
      cold?: number;
      reused?: boolean;
    }>;
  }
}
export function useLatency() {
  type Sample = {
    time: number;
    ms?: number;
    error?: string;
    cold?: number;
    reused?: boolean;
  };
  const [samples, set] = useState<Record<string, Sample>>(
    () => read("latency") ?? {},
  );
  const results: Record<string, string | number> = {};
  for (const [id, r] of Object.entries(samples)) {
    if (Date.now() - r.time >= ttl) continue;
    results[id] =
      r.ms ??
      (r.error === "timeout"
        ? t("Нет ответа", "No reply")
        : r.error === "inactive"
          ? t("Не применён", "Not applied")
          : r.error === "rpc"
            ? t("Ошибка RPC", "RPC error")
            : t("Ошибка", "Error"));
  }
  function title(id: string) {
    const r = samples[id];
    if (!r?.cold || results[id] === undefined)
      return t(
        "Время HTTPS-запроса через применённый узел",
        "HTTPS request via the applied server",
      );
    return (
      (r.reused
        ? t("Повторный запрос. ", "Reused connection. ")
        : t("Первый запрос. ", "First request. ")) +
      t("Подключение ", "Cold request ") +
      r.cold +
      t(" мс", " ms")
    );
  }
  function record(id: string, r: Sample) {
    const next = { ...samplesRef.current, [id]: r };
    for (const key of Object.keys(next))
      if (Date.now() - next[key].time >= ttl) delete next[key];
    samplesRef.current = next;
    save("latency", next);
    set(next);
  }
  const samplesRef = useRef(samples);
  const [current, show] = useState(""),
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
        let r = await window.veyraProbe(id);
        for (let retry = 0; r.error === "busy" && retry < 8; retry++) {
          report(
            t("Ожидание очереди ", "Queued ") + done + " / " + unique.length,
          );
          await new Promise((resolve) => setTimeout(resolve, 750));
          if (stop.current) break;
          r = await window.veyraProbe(id);
        }
        if (r.error === "busy") {
          show("");
          report(
            (stop.current
              ? t("Остановлено", "Stopped")
              : t(
                  "Измеритель занят, повторите позже",
                  "Probe busy, retry later",
                )) +
              " " +
              done +
              " / " +
              unique.length,
          );
          return;
        }
        record(id, { ...r, time: Date.now() });
      } catch {
        record(id, { error: "rpc", time: Date.now() });
      }
      done++;
    }
    show("");
    report(
      (stop.current ? t("Остановлено", "Stopped") : t("Проверено", "Checked")) +
        " " +
        done +
        " / " +
        unique.length,
    );
  }
  return {
    results,
    title,
    current,
    progress,
    check,
    cancel: () => {
      stop.current = true;
    },
  };
}
