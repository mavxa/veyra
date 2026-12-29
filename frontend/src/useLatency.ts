import { t } from "./lang";
import { read, save, ttl } from "./history";
import { useRef, useState, useEffect } from "react";
type Measurement = {
  code?: string;
  ms?: number;
  error?: string;
  cold?: number;
  reused?: boolean;
};
export type History = Record<string, [number, number | null, string?][]>;
export function probeError(code?: string) {
  if (code?.match(/^http[1-5]\d{2}$/)) return "HTTP " + code.slice(4);
  const labels: Record<string, string> = {
    timeout: t("Таймаут", "Timeout"),
    tls: "TLS",
    cert: t("Сертификат", "Certificate"),
    socks: "SOCKS",
    connect: t("Соединение", "Connect"),
    receive: t("Приём данных", "Receive"),
    transfer: t("Передача", "Transfer"),
    inactive: t("Не применён", "Not applied"),
    rpc: t("Ошибка RPC", "RPC error"),
    startup: "Xray",
  };
  return code
    ? (labels[code] ?? t("Ошибка", "Error"))
    : t("Нет ответа", "No reply");
}
declare global {
  interface Window {
    veyraProbe?: (
      ids: string[],
      service?: string,
    ) => Promise<Record<string, Measurement> & { error?: string }>;
    veyra_history?: () => Promise<History>;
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
  const [service, choose] = useState("");
  const [codes, setCodes] = useState<Record<string, string>>({});
  const results: Record<string, string | number> = {};
  for (const [id, r] of Object.entries(samples)) {
    if (Date.now() - r.time >= ttl) continue;
    results[id] = r.ms ?? probeError(r.error);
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
  const [past, update] = useState<History>({});
  for (const [id, rows] of Object.entries(past)) {
    const last = rows.at(-1);
    if (
      last &&
      (results[id] === undefined ||
        last[0] > Math.floor(samples[id].time / 1000))
    )
      results[id] = last[1] ?? probeError(last[2]);
  }
  function refresh() {
    window
      .veyra_history?.()
      .then(update)
      .catch(() => {});
  }
  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 60000);
    return () => clearInterval(id);
  }, []);
  const [current, show] = useState(""),
    [progress, report] = useState("");
  const stop = useRef(false);
  async function check(ids: string[], testService = service) {
    if (!window.veyraProbe || current) return;
    const unique = [...new Set(ids)];
    stop.current = false;
    let done = 0;
    show("starting");
    try {
      const limit = (await window.veyraSettings?.())?.parallel ?? 5;
      if (![0, 1, 3, 5, 10].includes(limit)) throw Error();
      const size = testService ? Math.min(limit || 5, 5) : limit || 5;
      while (done < unique.length && !stop.current) {
        const batch = unique.slice(done, done + size);
        show(batch.join(","));
        report(done + " / " + unique.length);
        let result = await window.veyraProbe(batch, testService);
        for (
          let retry = 0;
          result.error === "busy" && retry < 8 && !stop.current;
          retry++
        ) {
          report(
            t("Ожидание очереди ", "Queued ") + done + " / " + unique.length,
          );
          await new Promise((resolve) => setTimeout(resolve, 750));
          if (!stop.current)
            result = await window.veyraProbe(batch, testService);
        }
        if (result.error === "busy") {
          report(t("Измеритель занят", "Probe busy"));
          return;
        }
        if (testService) {
          setCodes((previous) => ({
            ...previous,
            ...Object.fromEntries(
              batch.map((id) => [id, result[id]?.code ?? "error"]),
            ),
          }));
        } else
          for (const id of batch)
            record(id, {
              ...(result[id] ?? { error: result.error ?? "inactive" }),
              time: Date.now(),
            });
        done += batch.length;
      }
      report(
        (stop.current
          ? t("Остановлено", "Stopped")
          : t("Проверено", "Checked")) +
          " " +
          done +
          " / " +
          unique.length,
      );
    } catch {
      report(t("Ошибка RPC", "RPC error") + " " + done + " / " + unique.length);
    } finally {
      show("");
      refresh();
    }
  }
  return {
    service,
    codes,
    choose: (name: string) => {
      choose(name);
      setCodes({});
      report("");
    },
    results,
    title,
    current,
    progress,
    check,
    past,
    cancel: () => {
      stop.current = true;
    },
  };
}
