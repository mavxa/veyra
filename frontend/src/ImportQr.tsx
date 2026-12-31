import { useState } from "react";
import { t } from "./lang";

type Scanner = new (options: { formats: string[] }) => {
  detect: (image: ImageBitmap) => Promise<{ rawValue: string }[]>;
};

export function ImportQr({ field, inputName }: { field: "links" | "url"; inputName?: string }) {
  const [failed, setFailed] = useState(false);
  const Detector = (window as Window & { BarcodeDetector?: Scanner })
    .BarcodeDetector;
  if (!Detector) return null;
  return (
    <label>
      {field === "links"
        ? t("Ключ из QR", "Key from QR")
        : t("Подписка из QR", "Subscription from QR")}
      <input
        type="file"
        accept="image/png,image/jpeg,image/webp"
        onChange={async (e) => {
          const file = e.target.files?.[0];
          const input = e.target.form?.elements.namedItem(inputName ?? field);
          e.target.value = "";
          if (
            !file ||
            !(
              input instanceof HTMLInputElement ||
              input instanceof HTMLTextAreaElement
            )
          )
            return;
          setFailed(false);
          const old = input.value;
          try {
            if (
              file.size > 5 * 1024 * 1024 ||
              !["image/png", "image/jpeg", "image/webp"].includes(file.type)
            )
              throw Error();
            const image = await createImageBitmap(file);
            try {
              const values = await new Detector({
                formats: ["qr_code"],
              }).detect(image);
              if (values.length !== 1) throw Error();
              const value = values[0].rawValue.trim();
              const scheme =
                field === "url"
                  ? /^https:\/\//
                  : /^(ss|vmess|vless|trojan|hy2|hysteria2|socks5|http):\/\//;
              if (
                !scheme.test(value) ||
                /\s/.test(value) ||
                input.value !== old ||
                !input.isConnected
              )
                throw Error();
              if (
                field === "url" &&
                old &&
                !confirm(t("Заменить ссылку?", "Replace URL?"))
              )
                return;
              input.value =
                field === "links" && old ? old.trim() + "\n" + value : value;
            } finally {
              image.close();
            }
          } catch {
            setFailed(true);
          }
        }}
      />
      {failed && (
        <small role="alert">
          {t(
            "Нужен один подходящий QR-код до 5 МиБ.",
            "Use one matching QR code up to 5 MiB.",
          )}
        </small>
      )}
    </label>
  );
}
