import "@fontsource/barlow/latin-400.css";
import "@fontsource/barlow/latin-600.css";
import "@fontsource/barlow-condensed/latin-600.css";
import "@fontsource-variable/red-hat-mono/wght.css";
import "./styles.css";
import { Component, StrictMode, useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { savedRole, takeOver, useApp } from "./app-state.ts";
import { EditorPage } from "./pages/Editor.tsx";
import { ApprovalsPage, RunsPage, SchedulesPage, StoppedPage, WorkflowsPage } from "./pages/Lists.tsx";
import { RunPage } from "./pages/Run.tsx";
import { SignIn } from "./pages/SignIn.tsx";
import { HOME, Shell, Toasts } from "./parts/Shell.tsx";
import { Empty } from "./parts/ui.tsx";
import { go, linkTo, usePath } from "./router.ts";

function App() {
  const role = useApp((s) => s.role);
  const ready = useApp((s) => s.data !== null);
  const link = useApp((s) => s.link);
  const path = usePath();
  useEffect(() => { if (role && path === "/") go(HOME[role], true); }, [role, path]);

  if (link === "locked" || link === "displaced") return (
    <div className="gate"><Empty title={link === "locked" ? "The demo is open in another tab" : "The demo moved to another tab"} action={<button className="btn signal" onClick={takeOver}>Use it here</button>}>Only one tab can run the engine at a time, so two copies never work on the same data.</Empty></div>
  );
  if (!role || !ready) return savedRole() && link !== "failed" && link !== "offline" ? <p className="loading">Opening Relayflow…</p> : <SignIn />;
  const [, page, id] = path.split("/");
  if (page === "workflows") return id ? <EditorPage key={id} id={id} /> : <WorkflowsPage />;
  if (page === "runs") return id ? <RunPage key={id} id={id} /> : <RunsPage />;
  if (page === "approvals") return <ApprovalsPage />;
  if (page === "stopped") return <StoppedPage />;
  if (page === "schedules") return <SchedulesPage />;
  if (!page) return null;
  return <Shell><Empty title="There is no page here" action={<a className="btn" {...linkTo("/workflows")}>Go to Workflows</a>} /></Shell>;
}

class Guard extends Component<{ children: ReactNode }, { bad: boolean }> {
  override state = { bad: false };
  static getDerivedStateFromError() { return { bad: true }; }
  override render() {
    return this.state.bad ? <div className="gate"><Empty title="This page hit a problem" action={<button className="btn signal" onClick={() => location.assign("/")}>Reload</button>}>Your runs are saved and carry on after a reload.</Empty></div> : this.props.children;
  }
}

createRoot(document.getElementById("root")!).render(<StrictMode><Guard><App /><Toasts /></Guard></StrictMode>);
