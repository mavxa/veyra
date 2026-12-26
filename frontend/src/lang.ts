// LuCI resolves "auto" before rendering the document.
const ru = (document.documentElement.lang || navigator.language)
  .toLowerCase()
  .startsWith("ru");
export const t = (russian: string, english: string) => (ru ? russian : english);
