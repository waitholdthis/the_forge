/**
 * Shared data models for The Forge command center.
 */

export type ProjectType = "Web App" | "API" | "Edge Service" | "Physical Fabrication";

export type DeploymentStatus = "online" | "offline" | "in-progress";

/** Accent keys map to static Tailwind class sets in `ACCENTS` (src/data.ts). */
export type AccentKey = "sky" | "violet" | "teal" | "amber" | "rose" | "lime";

/**
 * A link in a project's asset manifest. `url` targets open in the system
 * browser; `path` targets are resolved against the user's home directory
 * and opened with the OS default handler (file manager, slicer, CAD, ...).
 */
export interface AssetLink {
  label: string;
  kind: "url" | "path";
  target: string;
  /** Icon key rendered on the button (see `Icon` in App.tsx). */
  icon: "github" | "figma" | "stl" | "dxf" | "brand" | "link" | "folder" | "doc";
}

export interface Project {
  id: string;
  name: string;
  type: ProjectType;
  description: string;
  /**
   * Fallback / manual status. For projects with a monitored `endpoint`,
   * the live uptime monitor overrides this at runtime.
   */
  status: DeploymentStatus;
  /** Production endpoint polled by the uptime monitor. Omit for offline-only work. */
  endpoint?: string;
  /** Infrastructure snapshot badges, e.g. "React/Vite", "Docker", "Nginx". */
  stack: string[];
  assets: AssetLink[];
  accent: AccentKey;
  /** Seed content for the persistent context scratchpad (Markdown). */
  defaultNote?: string;
}

/** Result shape returned by the Rust `check_endpoint` command. */
export interface EndpointCheckResult {
  online: boolean;
  latencyMs: number;
}

/** Live health entry tracked per monitored project. */
export interface EndpointHealth {
  status: DeploymentStatus;
  latencyMs: number | null;
  lastChecked: number | null;
  checking: boolean;
  /** Rolling window of recent latency samples for the sparkline. */
  history: number[];
}

export type KanbanColumnId = "backlog" | "active" | "review" | "done";

export type TaskPriority = "high" | "medium" | "low";

export type TaskKind = "feature" | "bug" | "chore";

export interface KanbanTask {
  id: string;
  projectId: string;
  title: string;
  detail?: string;
  priority: TaskPriority;
  kind: TaskKind;
  column: KanbanColumnId;
}

/** A local development workload (container, dev server, watcher...). */
export interface LocalWorkload {
  name: string;
  kind: "docker" | "process" | "service";
  detail: string;
  cpuPct: number;
  memMb: number;
  state: "running" | "idle" | "stopped";
}

export interface LlmModelState {
  name: string;
  params: string;
  quant: string;
  vramGb: number;
  state: "loaded" | "available" | "downloading";
}

export interface WorkstationSnapshot {
  hostname: string;
  cpuModel: string;
  cpuPct: number;
  cpuCores: number;
  memUsedGb: number;
  memTotalGb: number;
  gpuModel: string;
  gpuPct: number;
  vramUsedGb: number;
  vramTotalGb: number;
  diskUsedGb: number;
  diskTotalGb: number;
  netUpMbps: number;
  netDownMbps: number;
  ollamaEndpoint: string;
  ollamaOnline: boolean;
  activeModel: string;
  models: LlmModelState[];
  workloads: LocalWorkload[];
}
