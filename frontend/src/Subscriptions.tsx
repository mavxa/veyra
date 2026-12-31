import { useRef, useState } from "react";
import { ImportQr } from "./ImportQr";
import { t } from "./lang";

type Entry = { name: string; url: string; agent: string; device: string };

export function validateSubscriptions(entries: Pick<Entry, "name" | "url">[], names: string[]) {
  if (entries.length + names.length > 8)
    return t("Достигнут лимит подписок.", "Subscription limit reached.");
  const used = new Set(names.map(n => n.toLowerCase()));
  const urls = new Set<string>();
  for (const entry of entries) {
    const name = entry.name.toLowerCase();
    if (!/^[\p{L}\p{N} _-]+$/u.test(name) || new TextEncoder().encode(entry.name).length > 64 || used.has(name))
      return t("Проверьте названия. Нужны разные имена до 64 байт без специального форматирования.", "Use unique names of up to 64 bytes with letters, digits, spaces, _ or -.");
    used.add(name);
    try {
      const url = new URL(entry.url);
      if (entry.url.length > 4096 || url.protocol !== "https:" || url.username || url.password || url.port || url.hash || urls.has(url.href)) throw Error();
      urls.add(url.href);
    } catch {
      return t("Укажите разные HTTPS-ссылки без логина, пароля и фрагмента.", "Use distinct HTTPS URLs without login, password or fragment.");
    }
  }
  return null;
}

export function Subscriptions({ names, send, lock, notify }: {
  names: string[];
  send: (args: Entry) => Promise<string | null>;
  lock: (value: boolean) => void;
  notify: (message: string) => void;
}) {
  const [rows, setRows] = useState([0]);
  const next = useRef(1);
  const [results, report] = useState<string[]>([]);
  const slots = Math.max(0, 8 - names.length);
  async function submit(form: HTMLFormElement) {
    const values = new FormData(form);
    const batch = rows.map(id => {
      const get = (key: string) => String(values.get(key + id) ?? "").trim();
      return {id, entry: {name:get("name"), url:get("url"), agent:get("agent"), device:get("device")}};
    });
    const invalid = validateSubscriptions(batch.map(({entry}) => entry), names);
    if (invalid) {
      report([invalid]);
      return;
    }
    lock(true);
    notify("");
    const messages: string[] = [];
    const failed: number[] = [];
    try {
      for (const {id, entry} of batch) {
        report([...messages, entry.name + t(" · загрузка…", " · downloading…")]);
        let error;
        try {
          error = await send(entry);
        } catch {
          error = t("Нет ответа. Проверьте каталог перед повтором.", "No response. Check the catalog before retrying.");
        }
        if (error) failed.push(id);
        messages.push(entry.name + " · " + (error || t("добавлено", "added")));
      }
      report(messages);
      setRows(failed.length ? failed : [next.current++]);
      if (failed.length < batch.length)
        notify(t("Подписки сохранены. Примените каталог для запуска. Откат возвращает последнее изменение.", "Subscriptions saved. Apply the catalog to activate. Undo reverses the last change."));
    } finally {
      lock(false);
    }
  }
  return <form onSubmit={e => {e.preventDefault(); void submit(e.currentTarget);}}>
    <h2>{t("Подписки", "Subscriptions")} · {names.length}/8</h2>
    {slots > 0 ? <>
      {rows.map((id, i) => <fieldset className="subscription" key={id}>
        <legend>{t("Подписка", "Subscription")} {i + 1}</legend>
        <ImportQr field="url" inputName={"url"+id} />
        <input name={"name"+id} required maxLength={64} placeholder={t("Название", "Name")} aria-label={t("Название", "Name")} />
        <input name={"url"+id} required maxLength={4096} type="password" autoComplete="off" placeholder="https://…" aria-label={t("Ссылка на подписку", "Subscription URL")} />
        <input name={"agent"+id} maxLength={128} autoComplete="off" placeholder="User-Agent" aria-label="User-Agent" />
        <input name={"device"+id} type="password" maxLength={45} autoComplete="off" placeholder={t("HWID · UUID, если нужен", "HWID · UUID if required")} aria-label={t("HWID для провайдера", "Provider HWID")} />
        {rows.length > 1 && <button type="button" onClick={() => setRows(rows.filter(x => x !== id))}>{t("Убрать строку", "Remove row")}</button>}
      </fieldset>)}
      {rows.length < slots && <button type="button" onClick={() => setRows([...rows,next.current++])}>{t("Ещё подписка", "Add another subscription")}</button>}
      <button className="accent">{rows.length === 1 ? t("Добавить подписку", "Add subscription") : t("Добавить подписки", "Add subscriptions") + " · " + rows.length}</button>
    </> : <small>{t("Достигнут лимит подписок.", "Subscription limit reached.")}</small>}
    {!!results.length && <div aria-live="polite">{results.map((message,i) => <span key={i}>{message}</span>)}</div>}
  </form>;
}
