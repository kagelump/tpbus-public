// Debug mode flag: overlay the stop view with each point's distance to the nearest obstacle (what the label placer avoids). Toggled from the ⋯ menu; persisted.
const KEY = 'tpbus.debugField';
export const debugField = { on: false };
try {
  debugField.on = localStorage.getItem(KEY) === '1';
} catch {
  /* ignore */
}
const subs = new Set<() => void>();
export const onDebugField = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};
export function setDebugField(on: boolean) {
  debugField.on = on;
  try {
    localStorage.setItem(KEY, on ? '1' : '0');
  } catch {
    /* ignore */
  }
  for (const f of subs) f();
}
