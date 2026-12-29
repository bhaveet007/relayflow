import type { ReactNode } from "react";
import type { StepKind } from "../../../core/types.ts";

const I = ({ children }: { children: ReactNode }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="square" aria-hidden="true">{children}</svg>
);
export const KIND_ICON: Record<StepKind, ReactNode> = {
  trigger: <I><path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z" /></I>,
  condition: <I><path d="M8 1.5 14.5 8 8 14.5 1.5 8zM8 5v3.5M8 10.8v.200" /></I>,
  http: <I><path d="M1.5 5.5h12M10.5 2.5l3 3-3 3M14.5 10.5h-12M5.5 7.5l-3 3 3 3" /></I>,
  transform: <I><path d="M2 3h12M2 13h12M5 3l6 10M11 3 5 13" /></I>,
  ai: <I><path d="M2.5 2.5h11v11h-11zM5 6h6M5 8h6M5 10h3.5" /></I>,
  approval: <I><circle cx="8" cy="5" r="2.7" /><path d="M2.5 14.5c.500-3 2.5-4.5 5.5-4.5s5 1.5 5.5 4.5" /></I>,
  delay: <I><circle cx="8" cy="8" r="6.3" /><path d="M8 4v4.3l3 1.7" /></I>,
};
export const Icon = {
  undo: <I><path d="M5 2.5 2 5.5l3 3M2.5 5.5H10a4 4 0 0 1 0 8H5" /></I>,
  redo: <I><path d="m11 2.5 3 3-3 3M13.5 5.5H6a4 4 0 0 0 0 8h5" /></I>,
  sun: <I><circle cx="8" cy="8" r="3" /><path d="M8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M13 3l-1 1M4 12l-1 1" /></I>,
  moon: <I><path d="M13.5 9.5A6 6 0 0 1 6.5 2.5a6 6 0 1 0 7 7z" /></I>,
  close: <I><path d="m3 3 10 10M13 3 3 13" /></I>,
  search: <I><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 4 4" /></I>,
  play: <I><path d="M4 2.5v11l9-5.5z" /></I>,
  pause: <I><path d="M5 3v10M11 3v10" /></I>,
  fit: <I><path d="M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4" /></I>,
  menu: <I><path d="M2 4h12M2 8h12M2 12h12" /></I>,
  tick: <I><path d="m3 8.5 3.5 3.5L13 4.5" /></I>,
};
