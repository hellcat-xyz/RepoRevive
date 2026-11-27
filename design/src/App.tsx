import { useEffect } from "react";
import { Landing } from "./components/Landing";
import { Theatre } from "./components/Theatre";
import { useRevival } from "./lib/useRevival";

export default function App() {
  const { state, start, reset, fastForward } = useRevival();
  const idle = state.phase === "idle" && !state.repo;

  useEffect(() => {
    document.title = state.repo
      ? `Reviving ${state.repo.name} · RepoRevive`
      : "RepoRevive · Raise the dead repo";
    window.scrollTo({ top: 0 });
  }, [state.repo]);

  if (idle) return <Landing onRevive={start} />;
  return <Theatre state={state} onReset={reset} onSkip={fastForward} />;
}
