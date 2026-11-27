import { useCallback, useEffect, useReducer, useRef } from "react";
import {
  buildScript,
  getFixes,
  parseRepo,
  type Diagnosis,
  type LogLevel,
  type Phase,
  type RepoInfo,
  type ScriptEvent,
  type Stage,
  type StageStatus,
} from "./simulation";

export interface AttemptRun {
  label: string;
  stages: Record<Stage, StageStatus>;
  outcome?: "kept" | "reverted";
  failMessage?: string;
}

export interface FixRun {
  id: string;
  diagnosisId: string;
  title: string;
  status: "queued" | "active" | "kept" | "reverted";
  attempts: AttemptRun[];
}

export interface LogLine {
  id: number;
  level: LogLevel;
  text: string;
  at: number;
}

export interface RevivalState {
  phase: Phase;
  repo: RepoInfo | null;
  logs: LogLine[];
  diagnoses: Diagnosis[];
  fixes: FixRun[];
  vitality: number;
  bpm: number;
  tests: [number, number] | null;
  propertyRuns: number;
  startedAt: number;
  finishedAt: number | null;
}

const initial: RevivalState = {
  phase: "idle",
  repo: null,
  logs: [],
  diagnoses: [],
  fixes: [],
  vitality: 0,
  bpm: 0,
  tests: null,
  propertyRuns: 0,
  startedAt: 0,
  finishedAt: null,
};

type Action = { type: "reset"; repo: RepoInfo | null } | { type: "event"; ev: ScriptEvent };

const pendingStages = (): Record<Stage, StageStatus> => ({
  apply: "pending",
  install: "pending",
  build: "pending",
  test: "pending",
});

function updateFix(fixes: FixRun[], id: string, fn: (f: FixRun) => FixRun) {
  return fixes.map((f) => (f.id === id ? fn(f) : f));
}

function reducer(state: RevivalState, action: Action): RevivalState {
  if (action.type === "reset") {
    if (!action.repo) return initial;
    const fixes: FixRun[] = getFixes(action.repo).map((f) => ({
      id: f.id,
      diagnosisId: f.diagnosisId,
      title: f.title,
      status: "queued",
      attempts: [],
    }));
    return { ...initial, repo: action.repo, fixes, startedAt: Date.now() };
  }

  const ev = action.ev;
  switch (ev.type) {
    case "log":
      return {
        ...state,
        logs: [
          ...state.logs,
          { id: state.logs.length, level: ev.level, text: ev.text, at: Date.now() },
        ],
      };
    case "phase":
      return {
        ...state,
        phase: ev.phase,
        finishedAt: ev.phase === "revived" ? Date.now() : state.finishedAt,
      };
    case "diagnosis":
      return { ...state, diagnoses: [...state.diagnoses, ev.diagnosis] };
    case "fixStart":
      return {
        ...state,
        fixes: updateFix(state.fixes, ev.fixId, (f) => ({ ...f, status: "active" })),
      };
    case "attemptStart": {
      const def = state.repo && getFixes(state.repo).find((f) => f.id === ev.fixId);
      const a = def?.attempts[ev.attempt];
      return {
        ...state,
        fixes: updateFix(state.fixes, ev.fixId, (f) => ({
          ...f,
          attempts: [
            ...f.attempts,
            { label: a?.label ?? "", stages: pendingStages(), failMessage: a?.failMessage },
          ],
        })),
      };
    }
    case "stage":
      return {
        ...state,
        fixes: updateFix(state.fixes, ev.fixId, (f) => ({
          ...f,
          attempts: f.attempts.map((a, i) =>
            i === ev.attempt ? { ...a, stages: { ...a.stages, [ev.stage]: ev.status } } : a,
          ),
        })),
      };
    case "attemptEnd":
      return {
        ...state,
        fixes: updateFix(state.fixes, ev.fixId, (f) => ({
          ...f,
          status: ev.outcome === "kept" ? "kept" : f.status,
          attempts: f.attempts.map((a, i) =>
            i === ev.attempt ? { ...a, outcome: ev.outcome } : a,
          ),
        })),
      };
    case "vitals":
      return { ...state, vitality: ev.vitality, bpm: ev.bpm, tests: ev.tests ?? state.tests };
    case "property":
      return { ...state, propertyRuns: ev.runs };
  }
}

export function useRevival() {
  const [state, dispatch] = useReducer(reducer, initial);
  const timer = useRef<number | undefined>(undefined);
  const speed = useRef(1.4);

  const stop = useCallback(() => window.clearTimeout(timer.current), []);

  const start = useCallback(
    (url: string) => {
      const repo = parseRepo(url);
      if (!repo) return false;
      stop();
      speed.current = 1.4;
      dispatch({ type: "reset", repo });
      const script = buildScript(repo);
      const step = (i: number) => {
        if (i >= script.length) return;
        const ev = script[i];
        timer.current = window.setTimeout(() => {
          dispatch({ type: "event", ev });
          step(i + 1);
        }, ev.wait / speed.current);
      };
      step(0);
      return true;
    },
    [stop],
  );

  const fastForward = useCallback(() => {
    speed.current = 12;
  }, []);

  const reset = useCallback(() => {
    stop();
    dispatch({ type: "reset", repo: null });
  }, [stop]);

  useEffect(() => stop, [stop]);

  return { state, start, reset, fastForward };
}
