const key = "veyra:language";
function preference() {
  try {
    const value = localStorage.getItem(key);
    if (value === "ru" || value === "en") return value;
  } catch {}
  return "auto";
}

export const language = preference();
// LuCI resolves "auto" before rendering the document.
const locale = language === "auto" ? document.documentElement.lang || navigator.language : language;
export const lang = locale.toLowerCase().startsWith("ru") ? "ru" : "en";
export const t = (russian: string, english: string) => (lang === "ru" ? russian : english);

export function changeLanguage(value: string) {
  if (!confirm(t(
    "Перезагрузить страницу? Несохранённые изменения будут потеряны.",
    "Reload the page? Unsaved changes will be lost.",
  ))) return;
  try {
    if (value === "auto") localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    alert(t("Браузер не сохранил язык.", "The browser could not save the language."));
    return;
  }
  location.reload();
}
