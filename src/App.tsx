import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { homeDir, join } from "@tauri-apps/api/path";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import {
  ACCENTS,
  INITIAL_TASKS,
  KANBAN_COLUMNS,
  PROJECTS,
  WORKSTATION_BASELINE,
} from "./data";
import type {
  AssetLink,
  DeploymentStatus,
  EndpointCheckResult,
  EndpointHealth,
  KanbanColumnId,
  KanbanTask,
  Project,
  ProjectType,
  WorkstationSnapshot,
} from "./types";

/* ------------------------------------------------------------------ */
/* Constants                                                           */
/* ------------------------------------------------------------------ */

const POLL_INTERVAL_MS = 15_000;
const TELEMETRY_INTERVAL_MS = 2_000;
const LATENCY_HISTORY_LEN = 24;

const PROJECT_TYPES: ProjectType[] = ["Web App", "API", "Edge Service", "Physical Fabrication"];

type ViewId = "portfolio" | "board" | "workstation";

/* ------------------------------------------------------------------ */
/* Tiny toast bus (no context plumbing needed)                         */
/* ------------------------------------------------------------------ */

interface Toast {
  id: number;
  message: string;
  tone: "info" | "error";
}

type ToastListener = (toast: Toast) => void;

let toastSeq = 0;
const toastListeners = new Set<ToastListener>();

function pushToast(message: string, tone: Toast["tone"] = "info"): void {
  const toast: Toast = { id: ++toastSeq, message, tone };
  toastListeners.forEach((fn) => fn(toast));
}

function ToastHub() {
  const [toasts, setToasts] = useState<Toast[]>([]);

  useEffect(() => {
    const listener: ToastListener = (toast) => {
      setToasts((prev) => [...prev.slice(-3), toast]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== toast.id));
      }, 4000);
    };
    toastListeners.add(listener);
    return () => {
      toastListeners.delete(listener);
    };
  }, []);

  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`rounded-lg border px-3 py-2 text-xs shadow-lg backdrop-blur ${
            t.tone === "error"
              ? "border-rose-500/40 bg-rose-950/80 text-rose-200"
              : "border-slate-700 bg-slate-900/90 text-slate-200"
          }`}
        >
          {t.message}
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Native bridge helpers                                               */
/* ------------------------------------------------------------------ */

/** Open a URL in the OS default browser (Tauri opener → window.open fallback). */
async function openExternalUrl(url: string): Promise<void> {
  try {
    if (isTauri()) {
      await openUrl(url);
    } else {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  } catch (err) {
    pushToast(`Could not open URL: ${String(err)}`, "error");
  }
}

/** Open a $HOME-relative path with the OS default handler. */
async function openLocalAsset(relativePath: string): Promise<void> {
  if (!isTauri()) {
    pushToast(`Local asset (desktop build only): ~/${relativePath}`);
    return;
  }
  try {
    const absolute = await join(await homeDir(), relativePath);
    await openPath(absolute);
  } catch (err) {
    pushToast(`Could not open ~/${relativePath}: ${String(err)}`, "error");
  }
}

function openAsset(asset: AssetLink): void {
  if (asset.kind === "url") void openExternalUrl(asset.target);
  else void openLocalAsset(asset.target);
}

/**
 * Probe a single endpoint. Inside Tauri this calls the Rust `check_endpoint`
 * command (TCP connect probe — immune to webview CORS). In a plain browser
 * (`npm run dev` without Tauri) it falls back to a deterministic simulation
 * so the UI stays fully demoable.
 */
async function probeEndpoint(project: Project): Promise<EndpointCheckResult> {
  if (isTauri()) {
    return invoke<EndpointCheckResult>("check_endpoint", { endpoint: project.endpoint });
  }
  await new Promise((r) => window.setTimeout(r, 150 + Math.random() * 350));
  if (project.status === "offline") {
    return { online: false, latencyMs: 0 };
  }
  return { online: true, latencyMs: Math.round(22 + Math.random() * 68) };
}

/* ------------------------------------------------------------------ */
/* Hooks                                                               */
/* ------------------------------------------------------------------ */

/** JSON-serialized localStorage state with lazy init. */
function useLocalStorage<T>(key: string, initial: T): [T, (next: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = window.localStorage.getItem(key);
      return raw !== null ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });

  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValue((prev) => {
        const resolved = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
        try {
          window.localStorage.setItem(key, JSON.stringify(resolved));
        } catch {
          /* storage full / unavailable — keep in-memory state */
        }
        return resolved;
      });
    },
    [key],
  );

  return [value, set];
}

/** Poll every monitored endpoint on an interval and keep rolling health state. */
function useUptimeMonitor(projects: Project[]): Record<string, EndpointHealth> {
  const monitored = useMemo(() => projects.filter((p) => p.endpoint), [projects]);

  const [health, setHealth] = useState<Record<string, EndpointHealth>>(() =>
    Object.fromEntries(
      monitored.map((p) => [
        p.id,
        { status: p.status, latencyMs: null, lastChecked: null, checking: true, history: [] },
      ]),
    ),
  );

  useEffect(() => {
    let cancelled = false;

    const sweep = () => {
      setHealth((prev) => {
        const next = { ...prev };
        for (const p of monitored) {
          const cur = next[p.id];
          if (cur) next[p.id] = { ...cur, checking: true };
        }
        return next;
      });

      for (const project of monitored) {
        void probeEndpoint(project)
          .then((res) => {
            if (cancelled) return;
            setHealth((prev) => {
              const cur = prev[project.id] ?? {
                status: project.status,
                latencyMs: null,
                lastChecked: null,
                checking: false,
                history: [],
              };
              const history = res.online
                ? [...cur.history, res.latencyMs].slice(-LATENCY_HISTORY_LEN)
                : cur.history;
              return {
                ...prev,
                [project.id]: {
                  status: res.online ? "online" : "offline",
                  latencyMs: res.online ? res.latencyMs : null,
                  lastChecked: Date.now(),
                  checking: false,
                  history,
                },
              };
            });
          })
          .catch(() => {
            if (cancelled) return;
            setHealth((prev) => ({
              ...prev,
              [project.id]: {
                status: "offline",
                latencyMs: null,
                lastChecked: Date.now(),
                checking: false,
                history: prev[project.id]?.history ?? [],
              },
            }));
          });
      }
    };

    sweep();
    const id = window.setInterval(sweep, POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [monitored]);

  return health;
}

/** Clamped random walk used to animate telemetry values. */
function drift(value: number, step: number, min: number, max: number): number {
  const next = value + (Math.random() - 0.5) * 2 * step;
  return Math.min(max, Math.max(min, next));
}

/**
 * Local workstation telemetry. Values random-walk around the configured
 * baseline; swap `WORKSTATION_BASELINE` + this hook for a Rust `sysinfo`
 * command to feed real hardware counters through the same interfaces.
 */
function useWorkstationTelemetry(): WorkstationSnapshot {
  const [snapshot, setSnapshot] = useState<WorkstationSnapshot>(WORKSTATION_BASELINE);

  useEffect(() => {
    const id = window.setInterval(() => {
      setSnapshot((prev) => ({
        ...prev,
        cpuPct: drift(prev.cpuPct, 4, 6, 92),
        gpuPct: drift(prev.gpuPct, 5, 2, 98),
        memUsedGb: drift(prev.memUsedGb, 0.4, 12, prev.memTotalGb - 4),
        vramUsedGb: drift(prev.vramUsedGb, 0.2, 1, prev.vramTotalGb - 1),
        netUpMbps: drift(prev.netUpMbps, 3, 0.2, 240),
        netDownMbps: drift(prev.netDownMbps, 9, 1, 940),
        workloads: prev.workloads.map((w) =>
          w.state === "running" ? { ...w, cpuPct: drift(w.cpuPct, 1.2, 0.1, 60) } : w,
        ),
      }));
    }, TELEMETRY_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, []);

  return snapshot;
}

/* ------------------------------------------------------------------ */
/* Minimal Markdown renderer (bold, italic, code, links, lists, h1-3)  */
/* ------------------------------------------------------------------ */

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;
  let cursor = 0;
  let index = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) nodes.push(text.slice(cursor, match.index));
    const token = match[0];
    const key = `${keyPrefix}-${index++}`;

    if (token.startsWith("**")) {
      nodes.push(
        <strong key={key} className="font-semibold text-slate-100">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("`")) {
      nodes.push(
        <code key={key} className="rounded bg-slate-800 px-1 py-0.5 font-mono text-[11px] text-teal-300">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("[")) {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      if (link) {
        const [, label, href] = link;
        nodes.push(
          <span
            key={key}
            role="link"
            tabIndex={0}
            onClick={() => void openExternalUrl(href)}
            onKeyDown={(e) => e.key === "Enter" && void openExternalUrl(href)}
            className="cursor-pointer text-sky-400 hover:underline"
          >
            {label}
          </span>,
        );
      } else {
        nodes.push(token);
      }
    } else {
      nodes.push(
        <em key={key} className="italic text-slate-300">
          {token.slice(1, -1)}
        </em>,
      );
    }
    cursor = match.index + token.length;
  }

  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

function Markdown({ source }: { source: string }) {
  const blocks: ReactNode[] = [];
  const lines = source.split("\n");

  lines.forEach((line, i) => {
    const key = `md-${i}`;
    const trimmed = line.trim();

    if (trimmed === "") {
      blocks.push(<div key={key} className="h-2" />);
    } else if (trimmed.startsWith("### ")) {
      blocks.push(
        <h5 key={key} className="mt-1 text-xs font-semibold uppercase tracking-wide text-slate-300">
          {renderInline(trimmed.slice(4), key)}
        </h5>,
      );
    } else if (trimmed.startsWith("## ")) {
      blocks.push(
        <h4 key={key} className="mt-1 text-sm font-semibold text-slate-200">
          {renderInline(trimmed.slice(3), key)}
        </h4>,
      );
    } else if (trimmed.startsWith("# ")) {
      blocks.push(
        <h3 key={key} className="mt-1 text-base font-semibold text-slate-100">
          {renderInline(trimmed.slice(2), key)}
        </h3>,
      );
    } else if (/^- \[( |x)\] /.test(trimmed)) {
      const done = trimmed[3] === "x";
      blocks.push(
        <div key={key} className="flex items-start gap-2">
          <span
            className={`mt-0.5 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border text-[9px] ${
              done ? "border-emerald-500/60 bg-emerald-500/20 text-emerald-400" : "border-slate-600"
            }`}
          >
            {done ? "✓" : ""}
          </span>
          <span className={done ? "text-slate-500 line-through" : ""}>
            {renderInline(trimmed.slice(6), key)}
          </span>
        </div>,
      );
    } else if (trimmed.startsWith("- ")) {
      blocks.push(
        <div key={key} className="flex items-start gap-2">
          <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-slate-500" />
          <span>{renderInline(trimmed.slice(2), key)}</span>
        </div>,
      );
    } else {
      blocks.push(<p key={key}>{renderInline(trimmed, key)}</p>);
    }
  });

  return <div className="space-y-1 text-xs leading-relaxed text-slate-400">{blocks}</div>;
}

/* ------------------------------------------------------------------ */
/* Icons (inline SVG, stroke-based, lucide-style)                      */
/* ------------------------------------------------------------------ */

const ICON_PATHS: Record<string, ReactNode> = {
  grid: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1.5" />
      <rect x="14" y="3" width="7" height="7" rx="1.5" />
      <rect x="3" y="14" width="7" height="7" rx="1.5" />
      <rect x="14" y="14" width="7" height="7" rx="1.5" />
    </>
  ),
  board: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M9 3v18M15 3v10" />
    </>
  ),
  cpu: (
    <>
      <rect x="5" y="5" width="14" height="14" rx="2" />
      <rect x="9.5" y="9.5" width="5" height="5" rx="0.5" />
      <path d="M9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3" />
    </>
  ),
  activity: <path d="M22 12h-4l-3 8L9 4l-3 8H2" />,
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.6 3.8 5.7 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3z" />
    </>
  ),
  github: (
    <path d="M9 19c-4.5 1.4-4.5-2.5-6-3m12 5v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1-.3-3.4 1.3a11.8 11.8 0 0 0-6.2 0C6.5 2.8 5.5 3.1 5.5 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4.1 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21" />
  ),
  figma: (
    <>
      <path d="M8.5 2h3.5v7H8.5a3.5 3.5 0 1 1 0-7z" />
      <path d="M12 2h3.5a3.5 3.5 0 1 1 0 7H12V2z" />
      <path d="M12 9h3.5a3.5 3.5 0 1 1-3.5 3.5V9z" />
      <path d="M8.5 9H12v7H8.5a3.5 3.5 0 1 1 0-7z" />
      <path d="M8.5 16H12v2.5A3.5 3.5 0 1 1 8.5 16z" />
    </>
  ),
  cube: (
    <>
      <path d="M21 8l-9-5-9 5v8l9 5 9-5V8z" />
      <path d="M3 8l9 5 9-5M12 13v8" />
    </>
  ),
  layers: (
    <>
      <path d="M12 2L2 7.5 12 13l10-5.5L12 2z" />
      <path d="M2 12.5L12 18l10-5.5M2 17.5L12 23l10-5.5" />
    </>
  ),
  brand: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5a4.5 4.5 0 1 0 4.5 4.5c0-1.2-1-1.5-1.8-1.5H13a1 1 0 0 1-1-1V8.5a1 1 0 0 0 0-1z" />
    </>
  ),
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />,
  doc: (
    <>
      <path d="M6 2h8l4 4v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z" />
      <path d="M14 2v4h4M9 13h6M9 17h6" />
    </>
  ),
  link: (
    <>
      <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
    </>
  ),
  bolt: <path d="M13 2L4 14h6l-1 8 9-12h-6l1-8z" />,
  note: (
    <>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
    </>
  ),
  chevronDown: <path d="M6 9l6 6 6-6" />,
  chevronLeft: <path d="M15 18l-6-6 6-6" />,
  chevronRight: <path d="M9 18l6-6-6-6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  x: <path d="M18 6L6 18M6 6l12 12" />,
  server: (
    <>
      <rect x="2" y="3" width="20" height="7" rx="2" />
      <rect x="2" y="14" width="20" height="7" rx="2" />
      <path d="M6 6.5h.01M6 17.5h.01" />
    </>
  ),
  brain: (
    <>
      <path d="M9.5 2A2.5 2.5 0 0 0 7 4.5v.6A3.5 3.5 0 0 0 4.5 8.5c0 .7.2 1.3.6 1.9A3.5 3.5 0 0 0 4 13.5 3.5 3.5 0 0 0 7 17v.5A2.5 2.5 0 0 0 9.5 20c1 0 1.9-.6 2.3-1.5h.4c.4.9 1.3 1.5 2.3 1.5A2.5 2.5 0 0 0 17 17.5V17a3.5 3.5 0 0 0 3-3.5c0-1.2-.6-2.3-1.5-3 .4-.6.6-1.2.6-1.9A3.5 3.5 0 0 0 17 5.1v-.6A2.5 2.5 0 0 0 14.5 2c-1 0-1.9.6-2.3 1.5h-.4A2.5 2.5 0 0 0 9.5 2z" />
      <path d="M12 3.5v15" />
    </>
  ),
};

function Icon({ name, className = "h-4 w-4" }: { name: keyof typeof ICON_PATHS; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      {ICON_PATHS[name]}
    </svg>
  );
}

const ASSET_ICON: Record<AssetLink["icon"], keyof typeof ICON_PATHS> = {
  github: "github",
  figma: "figma",
  stl: "cube",
  dxf: "layers",
  brand: "brand",
  folder: "folder",
  doc: "doc",
  link: "link",
};

/* ------------------------------------------------------------------ */
/* Shared presentational pieces                                        */
/* ------------------------------------------------------------------ */

const STATUS_META: Record<DeploymentStatus, { label: string; dot: string; badge: string }> = {
  online: {
    label: "Online",
    dot: "bg-emerald-400",
    badge: "border-emerald-500/30 bg-emerald-500/10 text-emerald-400",
  },
  offline: {
    label: "Offline",
    dot: "bg-rose-400",
    badge: "border-rose-500/30 bg-rose-500/10 text-rose-400",
  },
  "in-progress": {
    label: "In Progress",
    dot: "bg-amber-400",
    badge: "border-amber-500/30 bg-amber-500/10 text-amber-400",
  },
};

function StatusBadge({ status, pulsing }: { status: DeploymentStatus; pulsing?: boolean }) {
  const meta = STATUS_META[status];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${meta.badge}`}
    >
      <span className="relative flex h-1.5 w-1.5">
        {pulsing && status === "online" && (
          <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 ${meta.dot}`} />
        )}
        <span className={`relative inline-flex h-1.5 w-1.5 rounded-full ${meta.dot}`} />
      </span>
      {meta.label}
    </span>
  );
}

function Sparkline({ points, className = "text-emerald-400" }: { points: number[]; className?: string }) {
  if (points.length < 2) return null;
  const w = 72;
  const h = 20;
  const max = Math.max(...points, 1);
  const min = Math.min(...points, 0);
  const span = Math.max(max - min, 1);
  const coords = points
    .map((p, i) => `${((i / (points.length - 1)) * w).toFixed(1)},${(h - 3 - ((p - min) / span) * (h - 6)).toFixed(1)}`)
    .join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className={`h-5 w-[72px] ${className}`} aria-hidden="true">
      <polyline points={coords} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

function SectionHeading({ icon, title, hint }: { icon: keyof typeof ICON_PATHS; title: string; hint?: string }) {
  return (
    <div className="mb-3 flex items-baseline gap-2">
      <span className="flex items-center gap-2 text-sm font-semibold text-slate-200">
        <Icon name={icon} className="h-4 w-4 text-slate-500" />
        {title}
      </span>
      {hint && <span className="text-xs text-slate-600">{hint}</span>}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Module A + B: Project card with live status & asset manifest        */
/* ------------------------------------------------------------------ */

function effectiveStatus(project: Project, health?: EndpointHealth): DeploymentStatus {
  if (project.status === "in-progress") return "in-progress";
  if (project.endpoint && health) return health.status;
  return project.status;
}

function AssetButton({ asset }: { asset: AssetLink }) {
  return (
    <button
      type="button"
      onClick={() => openAsset(asset)}
      title={asset.kind === "path" ? `~/${asset.target}` : asset.target}
      className="inline-flex items-center gap-1.5 rounded-md border border-slate-800 bg-slate-900 px-2 py-1 text-[11px] font-medium text-slate-400 transition-colors hover:border-slate-600 hover:bg-slate-800 hover:text-slate-200"
    >
      <Icon name={ASSET_ICON[asset.icon]} className="h-3 w-3" />
      {asset.label}
    </button>
  );
}

function Scratchpad({ project }: { project: Project }) {
  const [note, setNote] = useLocalStorage<string>(`forge.note.${project.id}`, project.defaultNote ?? "");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);

  return (
    <div className="mt-3 border-t border-slate-800/80 pt-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between text-[11px] font-medium text-slate-500 transition-colors hover:text-slate-300"
      >
        <span className="inline-flex items-center gap-1.5">
          <Icon name="note" className="h-3 w-3" />
          Context Scratchpad
          {note.trim() !== "" && <span className={`h-1 w-1 rounded-full ${ACCENTS[project.accent].dot}`} />}
        </span>
        <Icon name="chevronDown" className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="mt-2 rounded-lg border border-slate-800 bg-slate-950/60 p-2.5">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-[10px] uppercase tracking-wider text-slate-600">
              Markdown · persisted locally
            </span>
            <button
              type="button"
              onClick={() => setEditing((v) => !v)}
              className="rounded border border-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-400 hover:border-slate-600 hover:text-slate-200"
            >
              {editing ? "Preview" : "Edit"}
            </button>
          </div>
          {editing ? (
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={6}
              spellCheck={false}
              placeholder="Leave yourself resume-context: routing quirks, volume mappings, kerf offsets..."
              className="w-full resize-y rounded-md border border-slate-800 bg-slate-900 p-2 font-mono text-[11px] leading-relaxed text-slate-300 outline-none placeholder:text-slate-600 focus:border-slate-600"
            />
          ) : note.trim() === "" ? (
            <p className="text-xs italic text-slate-600">No notes yet — hit Edit to capture context.</p>
          ) : (
            <Markdown source={note} />
          )}
        </div>
      )}
    </div>
  );
}

function ProjectCard({ project, health }: { project: Project; health?: EndpointHealth }) {
  const status = effectiveStatus(project, health);
  const accent = ACCENTS[project.accent];

  return (
    <article
      className={`group rounded-xl border border-slate-800 border-l-2 bg-slate-900/50 p-4 transition-colors hover:border-slate-700 hover:bg-slate-900/80 ${accent.border}`}
    >
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-sm font-semibold text-slate-100">{project.name}</h3>
          </div>
          <p className={`mt-0.5 text-[11px] font-medium uppercase tracking-wider ${accent.text}`}>
            {project.type}
          </p>
        </div>
        <div className="flex shrink-0 flex-col items-end gap-1">
          <StatusBadge status={status} pulsing />
          {project.endpoint && health?.latencyMs != null && status === "online" && (
            <span className="font-mono text-[11px] text-emerald-400/90">{health.latencyMs}ms</span>
          )}
          {project.endpoint && health?.checking && (
            <span className="text-[10px] text-slate-600">probing…</span>
          )}
        </div>
      </header>

      <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-slate-400">{project.description}</p>

      {project.endpoint && (
        <button
          type="button"
          onClick={() => void openExternalUrl(project.endpoint!)}
          className="mt-2 inline-flex max-w-full items-center gap-1 truncate font-mono text-[11px] text-slate-500 transition-colors hover:text-sky-400"
        >
          <Icon name="globe" className="h-3 w-3 shrink-0" />
          <span className="truncate">{project.endpoint.replace(/^https?:\/\//, "")}</span>
        </button>
      )}

      <div className="mt-3 flex flex-wrap gap-1">
        {project.stack.map((tech) => (
          <span
            key={tech}
            className="rounded border border-slate-800 bg-slate-950/80 px-1.5 py-0.5 text-[10px] font-medium text-slate-500"
          >
            {tech}
          </span>
        ))}
      </div>

      <div className="mt-3">
        <p className="mb-1.5 text-[10px] uppercase tracking-wider text-slate-600">Asset Manifest</p>
        <div className="flex flex-wrap gap-1.5">
          {project.assets.map((asset) => (
            <AssetButton key={asset.label} asset={asset} />
          ))}
        </div>
      </div>

      {health && health.history.length > 1 && (
        <div className="mt-3 flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-wider text-slate-600">Latency trend</span>
          <Sparkline points={health.history} className={accent.text} />
        </div>
      )}

      <Scratchpad project={project} />
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* Module B: Global infrastructure health widget                       */
/* ------------------------------------------------------------------ */

function HealthSummary({
  projects,
  health,
}: {
  projects: Project[];
  health: Record<string, EndpointHealth>;
}) {
  const monitored = projects.filter((p) => p.endpoint);
  const checked = monitored.filter((p) => health[p.id]?.lastChecked != null);
  const online = monitored.filter((p) => health[p.id]?.status === "online");
  const latencies = online
    .map((p) => health[p.id]?.latencyMs)
    .filter((v): v is number => v != null);
  const avgLatency = latencies.length
    ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length)
    : null;
  const uptimePct = checked.length ? Math.round((online.length / checked.length) * 1000) / 10 : null;
  const fabricating = projects.filter((p) => p.type === "Physical Fabrication" && p.status === "in-progress");
  const lastSweep = Math.max(0, ...monitored.map((p) => health[p.id]?.lastChecked ?? 0));

  const stats: { label: string; value: string; tone: string; sub: string }[] = [
    {
      label: "Global Uptime",
      value: uptimePct != null ? `${uptimePct}%` : "—",
      tone: uptimePct != null && uptimePct < 100 ? "text-amber-400" : "text-emerald-400",
      sub: `${online.length}/${monitored.length} endpoints up`,
    },
    {
      label: "Active Deployments",
      value: String(online.length),
      tone: "text-slate-100",
      sub: `${monitored.length} monitored`,
    },
    {
      label: "Avg Latency",
      value: avgLatency != null ? `${avgLatency}ms` : "—",
      tone: avgLatency != null && avgLatency > 200 ? "text-amber-400" : "text-slate-100",
      sub: `sweep every ${POLL_INTERVAL_MS / 1000}s`,
    },
    {
      label: "Fab Jobs Running",
      value: String(fabricating.length),
      tone: "text-slate-100",
      sub: "physical pipeline",
    },
  ];

  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/50 p-4">
      <div className="flex items-center justify-between">
        <SectionHeading icon="activity" title="Global Infrastructure Health" />
        <span className="mb-3 text-[10px] text-slate-600">
          {lastSweep > 0 ? `last sweep ${new Date(lastSweep).toLocaleTimeString()}` : "sweeping…"}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {stats.map((s) => (
          <div key={s.label} className="rounded-lg border border-slate-800/80 bg-slate-950/60 p-3">
            <p className="text-[10px] uppercase tracking-wider text-slate-500">{s.label}</p>
            <p className={`mt-1 text-xl font-semibold tabular-nums ${s.tone}`}>{s.value}</p>
            <p className="mt-0.5 text-[10px] text-slate-600">{s.sub}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Module C: Unified Kanban                                            */
/* ------------------------------------------------------------------ */

const PRIORITY_META: Record<KanbanTask["priority"], string> = {
  high: "border-rose-500/30 bg-rose-500/10 text-rose-400",
  medium: "border-amber-500/30 bg-amber-500/10 text-amber-400",
  low: "border-slate-600/40 bg-slate-700/20 text-slate-400",
};

const KIND_LABEL: Record<KanbanTask["kind"], string> = {
  feature: "FEAT",
  bug: "BUG",
  chore: "OPS",
};

function TaskCard({
  task,
  project,
  onMove,
  onDelete,
}: {
  task: KanbanTask;
  project: Project;
  onMove: (id: string, dir: -1 | 1) => void;
  onDelete: (id: string) => void;
}) {
  const accent = ACCENTS[project.accent];
  const colIndex = KANBAN_COLUMNS.findIndex((c) => c.id === task.column);

  return (
    <div
      className={`group rounded-lg border border-slate-800 border-l-2 bg-slate-900/70 p-2.5 transition-colors hover:border-slate-700 ${accent.border}`}
    >
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-medium leading-snug text-slate-200">{task.title}</p>
        <button
          type="button"
          onClick={() => onDelete(task.id)}
          className="shrink-0 text-slate-700 opacity-0 transition-opacity hover:text-rose-400 group-hover:opacity-100"
          title="Delete task"
        >
          <Icon name="x" className="h-3 w-3" />
        </button>
      </div>
      {task.detail && <p className="mt-1 text-[11px] leading-snug text-slate-500">{task.detail}</p>}
      <div className="mt-2 flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <span className={`inline-flex items-center gap-1 text-[10px] font-medium ${accent.text}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${accent.dot}`} />
            {project.name}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <span className={`rounded border px-1 py-px text-[9px] font-semibold ${PRIORITY_META[task.priority]}`}>
            {task.priority.toUpperCase()}
          </span>
          <span className="rounded border border-slate-700/60 bg-slate-800/60 px-1 py-px text-[9px] font-semibold text-slate-400">
            {KIND_LABEL[task.kind]}
          </span>
        </div>
      </div>
      <div className="mt-2 flex justify-between opacity-0 transition-opacity group-hover:opacity-100">
        <button
          type="button"
          disabled={colIndex <= 0}
          onClick={() => onMove(task.id, -1)}
          className="rounded border border-slate-800 px-1.5 py-0.5 text-slate-500 hover:border-slate-600 hover:text-slate-200 disabled:invisible"
          title="Move left"
        >
          <Icon name="chevronLeft" className="h-3 w-3" />
        </button>
        <button
          type="button"
          disabled={colIndex >= KANBAN_COLUMNS.length - 1}
          onClick={() => onMove(task.id, 1)}
          className="rounded border border-slate-800 px-1.5 py-0.5 text-slate-500 hover:border-slate-600 hover:text-slate-200 disabled:invisible"
          title="Move right"
        >
          <Icon name="chevronRight" className="h-3 w-3" />
        </button>
      </div>
    </div>
  );
}

function AddTaskForm({
  columnId,
  onAdd,
}: {
  columnId: KanbanColumnId;
  onAdd: (title: string, projectId: string, column: KanbanColumnId) => void;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [projectId, setProjectId] = useState(PROJECTS[0].id);

  const submit = () => {
    if (title.trim() === "") return;
    onAdd(title.trim(), projectId, columnId);
    setTitle("");
    setOpen(false);
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mt-1 flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-slate-800 py-1.5 text-[11px] text-slate-600 transition-colors hover:border-slate-600 hover:text-slate-300"
      >
        <Icon name="plus" className="h-3 w-3" /> Add task
      </button>
    );
  }

  return (
    <div className="mt-1 rounded-lg border border-slate-800 bg-slate-900/80 p-2">
      <input
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") submit();
          if (e.key === "Escape") setOpen(false);
        }}
        placeholder="Task title…"
        className="w-full rounded border border-slate-800 bg-slate-950 px-2 py-1 text-xs text-slate-200 outline-none placeholder:text-slate-600 focus:border-slate-600"
      />
      <div className="mt-1.5 flex items-center gap-1.5">
        <select
          value={projectId}
          onChange={(e) => setProjectId(e.target.value)}
          className="min-w-0 flex-1 rounded border border-slate-800 bg-slate-950 px-1.5 py-1 text-[11px] text-slate-300 outline-none focus:border-slate-600"
        >
          {PROJECTS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={submit}
          className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-medium text-emerald-400 hover:bg-emerald-500/20"
        >
          Add
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded border border-slate-800 px-1.5 py-1 text-slate-500 hover:text-slate-300"
        >
          <Icon name="x" className="h-3 w-3" />
        </button>
      </div>
    </div>
  );
}

function KanbanBoard({ projectsById }: { projectsById: Record<string, Project> }) {
  const [tasks, setTasks] = useLocalStorage<KanbanTask[]>("forge.board.v1", INITIAL_TASKS);

  const move = useCallback(
    (id: string, dir: -1 | 1) => {
      setTasks((prev) =>
        prev.map((t) => {
          if (t.id !== id) return t;
          const idx = KANBAN_COLUMNS.findIndex((c) => c.id === t.column);
          const next = KANBAN_COLUMNS[idx + dir];
          return next ? { ...t, column: next.id } : t;
        }),
      );
    },
    [setTasks],
  );

  const remove = useCallback(
    (id: string) => setTasks((prev) => prev.filter((t) => t.id !== id)),
    [setTasks],
  );

  const add = useCallback(
    (title: string, projectId: string, column: KanbanColumnId) => {
      setTasks((prev) => [
        ...prev,
        {
          id: `t${Date.now().toString(36)}`,
          projectId,
          title,
          priority: "medium",
          kind: "feature",
          column,
        },
      ]);
    },
    [setTasks],
  );

  return (
    <section>
      <SectionHeading icon="board" title="Unified Command Board" hint="cross-project backlog · persisted locally" />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {KANBAN_COLUMNS.map((col) => {
          const colTasks = tasks.filter((t) => t.column === col.id);
          return (
            <div key={col.id} className="rounded-xl border border-slate-800 bg-slate-900/40 p-2.5">
              <div className="mb-2 flex items-center justify-between px-1">
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{col.title}</h4>
                <span className="rounded-full border border-slate-800 bg-slate-950 px-1.5 text-[10px] tabular-nums text-slate-500">
                  {colTasks.length}
                </span>
              </div>
              <div className="flex flex-col gap-2">
                {colTasks.map((task) => {
                  const project = projectsById[task.projectId];
                  return project ? (
                    <TaskCard key={task.id} task={task} project={project} onMove={move} onDelete={remove} />
                  ) : null;
                })}
                <AddTaskForm columnId={col.id} onAdd={add} />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Module D: Workstation monitor                                       */
/* ------------------------------------------------------------------ */

function meterTone(pct: number): string {
  if (pct >= 85) return "bg-rose-400";
  if (pct >= 65) return "bg-amber-400";
  return "bg-emerald-400";
}

function Meter({ label, value, detail }: { label: string; value: number; detail: string }) {
  const pct = Math.round(value);
  return (
    <div>
      <div className="flex items-baseline justify-between">
        <span className="text-[11px] font-medium text-slate-400">{label}</span>
        <span className="font-mono text-[11px] tabular-nums text-slate-300">{detail}</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-800">
        <div
          className={`h-full rounded-full transition-all duration-700 ${meterTone(pct)}`}
          style={{ width: `${Math.min(100, pct)}%` }}
        />
      </div>
    </div>
  );
}

const MODEL_STATE_META: Record<string, string> = {
  loaded: "border-emerald-500/30 bg-emerald-500/10 text-emerald-400",
  available: "border-slate-700 bg-slate-800/60 text-slate-400",
  downloading: "border-sky-500/30 bg-sky-500/10 text-sky-400",
};

function WorkstationPanel({ snapshot }: { snapshot: WorkstationSnapshot }) {
  const memPct = (snapshot.memUsedGb / snapshot.memTotalGb) * 100;
  const vramPct = (snapshot.vramUsedGb / snapshot.vramTotalGb) * 100;
  const diskPct = (snapshot.diskUsedGb / snapshot.diskTotalGb) * 100;

  return (
    <div className="flex flex-col gap-4">
      {/* Node header */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-3.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Icon name="server" className="h-4 w-4 text-slate-500" />
            <span className="font-mono text-sm font-semibold text-slate-100">{snapshot.hostname}</span>
          </div>
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
          </span>
        </div>
        <p className="mt-1 text-[11px] text-slate-500">
          {snapshot.cpuModel} · {snapshot.cpuCores} threads · {snapshot.gpuModel}
        </p>

        <div className="mt-3 flex flex-col gap-2.5">
          <Meter label="CPU" value={snapshot.cpuPct} detail={`${Math.round(snapshot.cpuPct)}%`} />
          <Meter
            label="Memory"
            value={memPct}
            detail={`${snapshot.memUsedGb.toFixed(1)} / ${snapshot.memTotalGb} GB`}
          />
          <Meter label="GPU" value={snapshot.gpuPct} detail={`${Math.round(snapshot.gpuPct)}%`} />
          <Meter
            label="VRAM"
            value={vramPct}
            detail={`${snapshot.vramUsedGb.toFixed(1)} / ${snapshot.vramTotalGb} GB`}
          />
          <Meter
            label="Disk"
            value={diskPct}
            detail={`${(snapshot.diskUsedGb / 1024).toFixed(2)} / ${(snapshot.diskTotalGb / 1024).toFixed(1)} TB`}
          />
        </div>

        <div className="mt-3 flex items-center justify-between border-t border-slate-800/80 pt-2 font-mono text-[11px] text-slate-500">
          <span>
            ↑ <span className="text-slate-300">{snapshot.netUpMbps.toFixed(1)}</span> Mbps
          </span>
          <span>
            ↓ <span className="text-slate-300">{snapshot.netDownMbps.toFixed(1)}</span> Mbps
          </span>
        </div>
      </div>

      {/* Local LLM stack */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-3.5">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-2 text-xs font-semibold text-slate-200">
            <Icon name="brain" className="h-4 w-4 text-slate-500" />
            Local LLM Stack
          </span>
          <span
            className={`rounded-full border px-1.5 py-px text-[10px] font-medium ${
              snapshot.ollamaOnline
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-400"
                : "border-rose-500/30 bg-rose-500/10 text-rose-400"
            }`}
          >
            {snapshot.ollamaOnline ? "Ollama Up" : "Ollama Down"}
          </span>
        </div>
        <p className="mt-1 font-mono text-[10px] text-slate-600">{snapshot.ollamaEndpoint}</p>

        <div className="mt-2.5 flex flex-col gap-1.5">
          {snapshot.models.map((m) => (
            <div
              key={m.name}
              className={`flex items-center justify-between rounded-lg border px-2 py-1.5 ${
                m.name === snapshot.activeModel
                  ? "border-slate-700 bg-slate-800/60"
                  : "border-slate-800/80 bg-slate-950/40"
              }`}
            >
              <div className="min-w-0">
                <p className="truncate font-mono text-[11px] text-slate-300">{m.name}</p>
                <p className="text-[10px] text-slate-600">
                  {m.params} · {m.quant} · {m.vramGb} GB
                </p>
              </div>
              <span className={`ml-2 shrink-0 rounded border px-1.5 py-px text-[9px] font-semibold uppercase ${MODEL_STATE_META[m.state]}`}>
                {m.state}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Dev workloads */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-3.5">
        <span className="flex items-center gap-2 text-xs font-semibold text-slate-200">
          <Icon name="bolt" className="h-4 w-4 text-slate-500" />
          Local Dev Workloads
        </span>
        <div className="mt-2.5 flex flex-col gap-1">
          {snapshot.workloads.map((w) => (
            <div key={w.name} className="flex items-center justify-between rounded-lg px-1.5 py-1 hover:bg-slate-800/40">
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    w.state === "running" ? "bg-emerald-400" : w.state === "idle" ? "bg-slate-500" : "bg-rose-400"
                  }`}
                />
                <div className="min-w-0">
                  <p className="truncate font-mono text-[11px] text-slate-300">{w.name}</p>
                  <p className="truncate text-[10px] text-slate-600">
                    {w.kind} · {w.detail}
                  </p>
                </div>
              </div>
              <span className="ml-2 shrink-0 font-mono text-[10px] tabular-nums text-slate-500">
                {w.cpuPct.toFixed(1)}% · {w.memMb} MB
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Shell: sidebar + views                                              */
/* ------------------------------------------------------------------ */

const NAV_ITEMS: { id: ViewId; label: string; icon: keyof typeof ICON_PATHS; className?: string }[] = [
  { id: "portfolio", label: "Portfolio", icon: "grid" },
  { id: "board", label: "Command Board", icon: "board" },
  { id: "workstation", label: "Workstation", icon: "cpu", className: "xl:hidden" },
];

function Sidebar({
  view,
  onNavigate,
  onlineCount,
  monitoredCount,
}: {
  view: ViewId;
  onNavigate: (v: ViewId) => void;
  onlineCount: number;
  monitoredCount: number;
}) {
  return (
    <nav className="flex w-52 shrink-0 flex-col border-r border-slate-800 bg-slate-950/80 p-3">
      <div className="mb-6 flex items-center gap-2.5 px-1.5 pt-1">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-700 bg-gradient-to-br from-slate-800 to-slate-900">
          <Icon name="bolt" className="h-4 w-4 text-amber-400" />
        </div>
        <div>
          <h1 className="text-sm font-bold tracking-tight text-slate-100">The Forge</h1>
          <p className="text-[10px] text-slate-600">Command Center</p>
        </div>
      </div>

      <div className="flex flex-col gap-1">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onNavigate(item.id)}
            className={`flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium transition-colors ${item.className ?? ""} ${
              view === item.id
                ? "border border-slate-700 bg-slate-800/70 text-slate-100"
                : "border border-transparent text-slate-500 hover:bg-slate-900 hover:text-slate-300"
            }`}
          >
            <Icon name={item.icon} className="h-4 w-4" />
            {item.label}
          </button>
        ))}
      </div>

      <div className="mt-auto rounded-lg border border-slate-800 bg-slate-900/50 p-2.5">
        <p className="text-[10px] uppercase tracking-wider text-slate-600">Fleet Status</p>
        <p className="mt-1 text-xs text-slate-400">
          <span className={onlineCount === monitoredCount ? "text-emerald-400" : "text-amber-400"}>
            {onlineCount}/{monitoredCount}
          </span>{" "}
          endpoints online
        </p>
        <p className="mt-1.5 border-t border-slate-800/80 pt-1.5 text-[10px] text-slate-600">
          v0.1.0 · {isTauri() ? "native shell" : "browser preview"}
        </p>
      </div>
    </nav>
  );
}

function PortfolioView({
  health,
}: {
  health: Record<string, EndpointHealth>;
}) {
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<ProjectType | "all">("all");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return PROJECTS.filter((p) => {
      if (typeFilter !== "all" && p.type !== typeFilter) return false;
      if (q === "") return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.stack.some((s) => s.toLowerCase().includes(q))
      );
    });
  }, [query, typeFilter]);

  return (
    <div className="flex flex-col gap-5">
      <HealthSummary projects={PROJECTS} health={health} />

      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <SectionHeading icon="grid" title="Monitored Portfolio" hint={`${filtered.length} of ${PROJECTS.length} projects`} />
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="flex gap-1">
              {(["all", ...PROJECT_TYPES] as const).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTypeFilter(t as ProjectType | "all")}
                  className={`rounded-md border px-2 py-1 text-[10px] font-medium transition-colors ${
                    typeFilter === t
                      ? "border-slate-600 bg-slate-800 text-slate-200"
                      : "border-slate-800 bg-slate-950 text-slate-500 hover:text-slate-300"
                  }`}
                >
                  {t === "all" ? "All" : t}
                </button>
              ))}
            </div>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by name, stack…"
              className="w-44 rounded-md border border-slate-800 bg-slate-950 px-2.5 py-1 text-xs text-slate-300 outline-none placeholder:text-slate-600 focus:border-slate-600"
            />
          </div>
        </div>

        {filtered.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-800 py-10 text-center text-xs text-slate-600">
            No projects match the current filter.
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 3xl:grid-cols-3">
            {filtered.map((project) => (
              <ProjectCard key={project.id} project={project} health={health[project.id]} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Root                                                                */
/* ------------------------------------------------------------------ */

export default function App() {
  const [view, setView] = useState<ViewId>("portfolio");
  const health = useUptimeMonitor(PROJECTS);
  const workstation = useWorkstationTelemetry();

  const projectsById = useMemo(
    () => Object.fromEntries(PROJECTS.map((p) => [p.id, p])) as Record<string, Project>,
    [],
  );

  const monitored = PROJECTS.filter((p) => p.endpoint);
  const onlineCount = monitored.filter((p) => health[p.id]?.status === "online").length;

  const clockRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const tick = () => {
      if (clockRef.current) clockRef.current.textContent = new Date().toLocaleTimeString();
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <div className="flex h-screen overflow-hidden bg-slate-950 text-slate-300 antialiased">
      <Sidebar
        view={view}
        onNavigate={setView}
        onlineCount={onlineCount}
        monitoredCount={monitored.length}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center justify-between border-b border-slate-800 bg-slate-950/90 px-5">
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span className="font-medium text-slate-300">
              {NAV_ITEMS.find((n) => n.id === view)?.label}
            </span>
            <span className="text-slate-700">/</span>
            <span>multi-disciplinary control plane</span>
          </div>
          <span ref={clockRef} className="font-mono text-xs tabular-nums text-slate-500" />
        </header>

        <div className="flex min-h-0 flex-1">
          <main className="min-w-0 flex-1 overflow-y-auto p-5">
            {view === "portfolio" && <PortfolioView health={health} />}
            {view === "board" && <KanbanBoard projectsById={projectsById} />}
            {view === "workstation" && (
              <div className="mx-auto max-w-md">
                <SectionHeading icon="cpu" title="Local Node Monitor" hint="forge-node-01" />
                <WorkstationPanel snapshot={workstation} />
              </div>
            )}
          </main>

          <aside className="hidden w-80 shrink-0 overflow-y-auto border-l border-slate-800 bg-slate-950/60 p-4 xl:block">
            <SectionHeading icon="cpu" title="Local Node Monitor" />
            <WorkstationPanel snapshot={workstation} />
          </aside>
        </div>
      </div>

      <ToastHub />
    </div>
  );
}
