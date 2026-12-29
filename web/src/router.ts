import { useSyncExternalStore, type MouseEvent } from "react";

/** Set when the site is served from a subfolder; empty at the root of a domain. */
const base = import.meta.env.BASE_URL.replace(/\/$/, "");
const here = () => location.pathname.slice(base.length);
const subs = new Set<() => void>();
const ping = () => { for (const s of subs) s(); };
addEventListener("popstate", ping);
export function go(path: string, replace = false) {
  if (path === here()) return;
  history[replace ? "replaceState" : "pushState"](null, "", base + path);
  scrollTo(0, 0);
  ping();
}
export const usePath = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, here);
export const linkTo = (path: string) => ({
  href: base + path,
  onClick: (e: MouseEvent) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); go(path); },
});
