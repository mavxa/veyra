import { useEffect, useRef, useState } from "react";
import { t } from "./lang";

export type Options = {
  via: string | null;
  fingerprint: string | null;
  mux: number;
  fragment?: boolean;
  noise?: boolean;
};

export type Capabilities = { via: boolean; tls: boolean; mux: boolean; fragment?: boolean; noise?: boolean };

type Server = {
  id: string;
  name: string;
  source: string;
  enabled: boolean;
  options?: Options;
  capabilities?: Capabilities;
};

export function Transport({ node, servers, busy, error, close, save }: {
  node: Server;
  servers: Server[];
  busy: boolean;
  error: string;
  close: () => void;
  save: (options: Options) => Promise<boolean>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const modal = ref.current!;
    const opener = document.activeElement;
    modal.showModal();
    return () => {
      modal.close();
      // By now the dialog has unmounted and the catalog is enabled again.
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);
  const caps = node.capabilities;
  const [via, setVia] = useState(node.options?.via ?? "");
  const [fragment, setFragment] = useState(!!node.options?.fragment);
  const hops = new Map(servers.filter(n => n.enabled && !n.options?.via && n.id !== node.id)
    .map(n => [n.id, n]));
  const isHop = servers.some(n => n.options?.via === node.id);
  return (
    <dialog ref={ref} className="transportEditor" aria-labelledby="transport-title"
      onCancel={e => { if (busy) e.preventDefault(); else close(); }}>
      <form onSubmit={async e => {
        e.preventDefault();
        if (busy || !node.enabled) return;
        const fields = new FormData(e.currentTarget);
        if (await save({
          via: via || null,
          fragment,
          noise: fields.has("noise"),
          fingerprint: String(fields.get("fp") || "") || null,
          mux: Number(fields.get("mux") || 0),
        })) close();
      }}>
        <h2 id="transport-title">{t("Соединение", "Connection")} · {node.name}</h2>
        <small>{t("Общие настройки для всех копий этого узла. Вступают в силу после перезапуска Veyra.", "Applies to all copies of this server after restarting Veyra.")}</small>
        {!node.enabled && <p>{t("Сервер выключен. Можно сбросить настройки, в том числе недоступный первый узел.", "This server is disabled. You can clear its settings, including an unavailable first hop.")}</p>}
        {node.enabled && <>
        {caps?.via && !isHop && <>
          <label htmlFor="veyra-via">{t("Первый узел", "First hop")}</label>
          <select id="veyra-via" aria-describedby="veyra-via-help" name="via" value={via} onChange={e => setVia(e.target.value)} disabled={busy || fragment}>
            <option value="">{t("Без цепочки", "No chain")}</option>
            {[...hops.values()].map(n => <option key={n.id} value={n.id}>
              {n.name} · {n.source === "@manual" ? t("Мои ключи", "My keys") : n.source}
            </option>)}
          </select>
          <small id="veyra-via-help">{t("Сначала трафик идёт через выбранный узел, затем через этот сервер. Первый узел остаётся отдельным кандидатом в автовыборе. Для постоянной цепочки закрепите конечный сервер.", "Traffic reaches this server through the first hop. That hop remains an independent candidate in automatic mode. Pin the final server to always use the chain.")}</small>
        </>}
        {isHop && <small>{t("Сервер уже используется первым узлом.", "Already used as a first hop.")}</small>}
        {caps?.tls && <label>
          {t("Отпечаток TLS", "TLS fingerprint")}
          <select name="fp" defaultValue={node.options?.fingerprint ?? ""} disabled={busy}>
            <option value="">{t("Из профиля", "From profile")}</option>
            {["chrome","firefox","safari","ios","android","edge","random"].map(fp =>
              <option key={fp}>{fp}</option>)}
          </select>
        </label>}
        {caps?.mux && <label>
          {t("Потоки Mux", "Mux concurrency")}
          <select name="mux" defaultValue={node.options?.mux ?? 0} disabled={busy}>
            <option value="0">{t("Выключено", "Off")}</option>
            {[2,4,8,16].map(n => <option key={n}>{n}</option>)}
          </select>
        </label>}
        {caps?.fragment && <label className="transportToggle">
          <input type="checkbox" name="fragment" checked={fragment} disabled={busy || !!via}
            onChange={e => setFragment(e.target.checked)} />
          {t("Разбивать TLS ClientHello на части", "Fragment TLS ClientHello")}
        </label>}
        {caps?.fragment && <small>{t("Доступно без первого узла. Может увеличить задержку подключения.", "Available without a first hop. May increase connection time.")}</small>}
        {caps?.noise && <label className="transportToggle">
          <input type="checkbox" name="noise" defaultChecked={!!node.options?.noise} disabled={busy} />
          {t("Добавить шумовой UDP-пакет", "Add one UDP noise packet")}
        </label>}
        {caps?.noise && <small>{t("Дополнительные 32–64 байта при подключении. Некоторые серверы отклоняют такие пакеты.", "Adds 32–64 bytes on connection. Some servers may reject these packets.")}</small>}
        </>}
        {error && <p role="alert">{error}</p>}
        {node.enabled && <button disabled={busy} className="accent">{t("Сохранить соединение", "Save connection")}</button>}
        {node.options && <button type="button" disabled={busy} onClick={async () => {
          if (await save({via:null, mux:0, fingerprint:null})) close();
        }}>{t("Вернуть параметры профиля", "Use profile defaults")}</button>}
        <button type="button" disabled={busy} onClick={close}>{t("Отмена", "Cancel")}</button>
      </form>
    </dialog>
  );
}
