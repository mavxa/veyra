// Tab-local, no subscription URLs, names or keys.
export const ttl = 5 * 60 * 1000;
export function read<T>(key: string): T | undefined {
  try {
    const raw = sessionStorage.getItem("veyra:" + key);
    if (!raw) return;
    const { time, value } = JSON.parse(raw);
    if (Date.now() - time < ttl) return value;
    sessionStorage.removeItem("veyra:" + key);
  } catch {}
}
export function save(key: string, value: unknown) {
  try {
    sessionStorage.setItem(
      "veyra:" + key,
      JSON.stringify({ time: Date.now(), value }),
    );
  } catch {}
}
