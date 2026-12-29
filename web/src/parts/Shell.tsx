import { useEffect, useState, type ReactNode } from "react";
import type { Role } from "../../../core/types.ts";
import { ROLE_NAME } from "../../../core/api.ts";
import { act, dismiss, openGuide, say, setTheme, signIn, signOut, useApp } from "../app-state.ts";
import { Brand } from "../pages/SignIn.tsx";
import { go, linkTo, usePath } from "../router.ts";
import { Commands } from "./Commands.tsx";
import { Guide } from "./Guide.tsx";
import { Icon } from "./icons.tsx";
import { Dialog } from "./ui.tsx";

export const HOME: Record<Role, string> = { builder: "/workflows/refund-triage", approver: "/approvals", viewer: "/runs" };
export async function become(role: Role, to?: string) {
  await signIn(role);
  say(`You are now the ${ROLE_NAME[role]}`);
  if (to) go(to);
}

export function ThemeButton() {
  const theme = useApp((s) => s.theme);
  return <button className="icon-btn" onClick={() => setTheme(theme === "dark" ? "light" : "dark")} aria-label={theme === "dark" ? "Use the light theme" : "Use the dark theme"}>{theme === "dark" ? Icon.sun : Icon.moon}</button>;
}

export function HowButton({ text = "How this demo works" }: { text?: string }) {
  const [open, set] = useState(false);
  return <><button className="text-btn" onClick={() => set(true)}>{text}</button>{open && <How onClose={() => set(false)} />}</>;
}
function How({ onClose }: { onClose: () => void }) {
  const role = useApp((s) => s.role);
  const saved = useApp((s) => s.saved);
  const mode = __SERVER__ ? "server" : "demo";
  return (
    <Dialog title="How this demo works" onClose={onClose}>
      <div className="prose">
        {mode === "demo"
          ? <p><b>This demo runs the backend in your browser. The repository has the server version.</b> Both use the same engine, the same API and the same role checks. Here they run in a Web Worker and save to this browser. The server version uses Node, SQLite, live updates over SSE and separate worker processes.</p>
          : <p><b>This is the server version.</b> The engine runs in Node, history is saved in SQLite, and each worker is its own process. Killing a worker here ends that process.</p>}
        <p><b>What is real:</b> the history, leases, retries, timeouts, undo, schedules, versions and replay checks. Reload the page in the middle of a run and it carries on.</p>
        <p><b>What is practice:</b> refunds, emails and other calls go to built-in practice services, which add a short delay and remember repeated requests. Nothing is sent. All names and amounts are sample data.</p>
        {mode === "demo" && <p><b>AI steps</b> use built-in rules that match words and patterns. They are not a model, and their prices are practice prices. The server version can call a real provider when you give it a key.</p>}
        {mode === "demo" && <p><b>Killing a worker</b> here drops everything that worker was doing, with no warning to the engine. The other worker finds out only when the lease runs out.</p>}
        {!saved && <p className="warn">This browser is not letting the demo save, so a reload starts fresh.</p>}
        {role === "builder"
          ? <button className="btn" onClick={async () => { if (await act("POST", "/api/reset")) { say("The demo is back to its first state"); go("/workflows"); onClose(); } }}>Reset all demo data</button>
          : role && <p className="quiet">Only a Builder can reset the demo data.</p>}
      </div>
    </Dialog>
  );
}

export const Credits = () => (
  <footer className="credits">
    <span>Sample data only</span>
    <span><a href="https://bhaveet007.github.io" target="_blank" rel="noreferrer">Built by Bhaveet Kumar</a><a href="mailto:bhaveetkumar0@gmail.com?subject=Work%20with%20you">Work with me</a></span>
  </footer>
);

const NAV: [string, string][] = [["/workflows", "Workflows"], ["/runs", "Runs"], ["/approvals", "Approvals"], ["/stopped", "Stopped"], ["/schedules", "Schedules"]];

export function Shell({ children, fill }: { children: ReactNode; fill?: boolean }) {
  const path = usePath();
  const role = useApp((s) => s.role)!;
  const runs = useApp((s) => s.data!.runs);
  const link = useApp((s) => s.link);
  const saved = useApp((s) => s.saved);
  const noWorkers = useApp((s) => s.data!.workers.every((w) => !w.alive));
  const [cmd, setCmd] = useState(false);
  const count: Record<string, number> = { "/approvals": runs.filter((r) => r.waitingKey).length, "/stopped": runs.filter((r) => r.status === "parked").length };
  useEffect(() => {
    const f = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setCmd((o) => !o); } };
    addEventListener("keydown", f);
    return () => removeEventListener("keydown", f);
  }, []);
  return (
    <div className={`shell${fill ? " fill" : ""}`}>
      <a className="skip" href="#main">Skip to content</a>
      <header className="top">
        <a {...linkTo("/workflows")} className="home" aria-label="Relayflow, workflows"><Brand /></a>
        <nav aria-label="Main">
          {NAV.map(([to, name]) => <a key={to} {...linkTo(to)} aria-current={path.startsWith(to) ? "page" : undefined}>{name}{!!count[to] && <span className="count">{count[to]}</span>}</a>)}
        </nav>
        <div className="top-end">
          <button className="icon-btn cmd-btn" onClick={() => setCmd(true)} aria-label="Search and commands (Ctrl K)">{Icon.search}<kbd>Ctrl K</kbd></button>
          <ThemeButton />
          <label className="role-pick"><span className="sr">Your role</span>
            <select value={role} onChange={(e) => (e.target.value === "out" ? (void signOut(), go("/", true)) : void become(e.target.value as Role))}>
              <option value="builder">Builder</option><option value="approver">Approver</option><option value="viewer">Viewer</option><option value="out">Sign out</option>
            </select>
          </label>
        </div>
      </header>
      {link === "offline" && <div className="bar bad" role="status">The server cannot be reached. Runs carry on there, and this page catches up when it is back.</div>}
      {!saved && <div className="bar" role="status">This browser is not saving the demo, so a reload starts fresh.</div>}
      {noWorkers && <div className="bar bad" role="status"><span>No workers are running. Every run is safe and waiting.</span>{role === "builder" && <button className="btn small" onClick={() => void Promise.all([1, 2].map((n) => act("POST", `/api/workers/worker-${n}/start`)))}>Start the workers</button>}</div>}
      <Guide />
      <main id="main" tabIndex={-1}>{children}</main>
      <footer className="foot">
        <span><HowButton /><button className="text-btn" onClick={() => openGuide(true)}>Guided tour</button></span>
        <span><a href="https://bhaveet007.github.io" target="_blank" rel="noreferrer">Built by Bhaveet Kumar</a><a href="mailto:bhaveetkumar0@gmail.com?subject=Work%20with%20you">Work with me</a></span>
      </footer>
      {cmd && <Commands onClose={() => setCmd(false)} />}
    </div>
  );
}

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  return <div className="toasts" role="status" aria-live="polite">{toasts.map((t) => <div key={t.id} className={`toast${t.bad ? " bad" : ""}`}><span>{t.text}</span><button className="icon-btn" onClick={() => dismiss(t.id)} aria-label="Dismiss">{Icon.close}</button></div>)}</div>;
}
