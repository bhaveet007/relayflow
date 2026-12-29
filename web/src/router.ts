import { useSyncExternalStore, type MouseEvent } from "react";

const subs = new Set<() => void>();
const ping = () => { for (const s of subs) s(); };
addEventListener("popstate", ping);
export function go(path: string, replace = false) {
  if (path === location.pathname) return;
  history[replace ? "replaceState" : "pushState"](null, "", path);
  scrollTo(0, 0);
  ping();
}
export const usePath = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => location.pathname);
export const linkTo = (path: string) => ({
  href: path,
  onClick: (e: MouseEvent) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); go(path); },
});
