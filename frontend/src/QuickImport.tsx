import { useEffect, useRef, useState } from "react";
import { t } from "./lang";
import { validateSubscriptions } from "./Subscriptions";
import "./quick-import.css";

type Props = {
  names: string[];
  submit: (action: "add" | "subscribe", args: object) => Promise<string | null>;
};

export function QuickImport({ names, submit }: Props) {
  const modal = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const pending = useRef(0);
  const [value, setValue] = useState("");
  const [manual, setManual] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = value.trim();
  const subscription = /^https:\/\//i.test(input) && !/[\r\n]/.test(input);
  const keys = input.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const validKeys = keys.length > 0 && keys.every(line =>
    /^(ss|vmess|vless|trojan|hy2|hysteria2|socks5|http):\/\/\S/.test(line));

  useEffect(() => () => { pending.current++; }, []);
  function change(text: string) {
    pending.current++;
    setValue(text);
    setManual(false);
    setError("");
  }
  async function open(button: HTMLButtonElement, paste: boolean) {
    opener.current = button;
    modal.current!.showModal();
    field.current!.focus();
    if (!paste) return;
    const id = ++pending.current;
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      // HTTP LuCI and browsers without permission still support native paste.
    }
    if (pending.current !== id || !modal.current?.open) return;
    if (!text.trim()) setManual(true);
    else if (/^(https|ss|vmess|vless|trojan|hy2|hysteria2|socks5|http):\/\//i.test(text.trim())) change(text);
    else setError(t("В буфере нет ключа или ссылки на подписку.", "No key or subscription URL in the clipboard."));
  }
  async function save(form: HTMLFormElement) {
    if (busy) return;
    const entry = { name: String(new FormData(form).get("name") ?? "").trim(), url: input };
    const invalid = subscription ? validateSubscriptions([entry], names)
      : !validKeys ? t("Вставьте одну HTTPS-ссылку на подписку или ключи по одному на строку.", "Enter one HTTPS subscription URL or one key per line.")
      : new TextEncoder().encode(input).length > 65536 ? t("Объём ключей превышает 64 КиБ.", "Keys exceed 64 KiB.") : null;
    if (invalid) {
      setError(invalid);
      return;
    }
    setError("");
    setBusy(true);
    try {
      const message = subscription
        ? await submit("subscribe", { ...entry, agent: "", device: "" })
        : await submit("add", { links: keys.join("\n") });
      if (message) setError(message);
      else modal.current?.close();
    } catch {
      setError(t("Нет ответа. Проверьте каталог перед повтором.", "No response. Check the catalog before retrying."));
    } finally {
      setBusy(false);
    }
  }
  return <div className="quickImport">
    <button type="button" onClick={e => void open(e.currentTarget, false)}>
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>
      {t("Добавить", "Add")}
    </button>
    <button type="button" onClick={e => void open(e.currentTarget, true)}>
      <svg aria-hidden="true" viewBox="0 0 24 24">
        <rect x="8" y="3" width="8" height="5" rx="1.5" />
        <path d="M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" />
      </svg>
      {t("Вставить", "Paste")}
    </button>
    <dialog ref={modal} aria-labelledby="quick-title" onCancel={e => { if (busy) e.preventDefault(); }}
      onClose={() => {
        change("");
        modal.current?.querySelector("form")?.reset();
        // Native dialog close normally restores focus before this event fires.
        // Don't steal it back if the user has already tabbed to the next button.
        if (document.activeElement === document.body) opener.current?.focus();
      }}>
      <form autoComplete="off" onSubmit={e => { e.preventDefault(); void save(e.currentTarget); }}>
        <h2 id="quick-title">{t("Добавить источник", "Add source")}</h2>
        <label htmlFor="quick-input">{t("Ключи или ссылка на подписку", "Keys or subscription URL")}</label>
        <textarea id="quick-input" ref={field} required disabled={busy} spellCheck={false}
          autoCapitalize="none" autoCorrect="off" autoComplete="off" aria-describedby="quick-hint"
          placeholder="vless://… · ss://… · https://…" value={value} onChange={e => change(e.target.value)} />
        <small id="quick-hint" aria-live="polite">
          {manual ? t("Нажмите Ctrl+V или удерживайте поле и выберите «Вставить».", "Press Ctrl+V or touch and hold the field and choose Paste.")
            : subscription ? t("Подписка", "Subscription")
            : validKeys ? t("Ключей", "Keys") + " · " + keys.length
            : t("Одна ссылка на подписку или несколько ключей, каждый с новой строки.", "Enter one subscription URL or one key per line.")}
        </small>
        {subscription && <label>{t("Название подписки", "Subscription name")}
          <input name="name" required maxLength={64} disabled={busy} onChange={() => setError("")} />
        </label>}
        {validKeys && keys.some(line => /^(http|socks5):/.test(line)) &&
          <small>{t("SOCKS5 и HTTP не шифруют канал до прокси. Используйте доверенную сеть.", "SOCKS5 and HTTP do not encrypt the proxy hop. Use a trusted network.")}</small>}
        {error && <div role="alert">{error}</div>}
        <div className="quickActions">
          <button type="button" disabled={busy} onClick={() => modal.current?.close()}>{t("Отмена", "Cancel")}</button>
          <button type="submit" className="accent" disabled={busy || !input}>
            {busy ? t("Сохраняем…", "Saving…") : subscription ? t("Добавить подписку", "Add subscription") : t("Добавить ключи", "Add keys")}
          </button>
        </div>
      </form>
    </dialog>
  </div>;
}
