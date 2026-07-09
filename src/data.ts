import type { AccentKey, KanbanColumnId, KanbanTask, Project, WorkstationSnapshot } from "./types";

/**
 * Static Tailwind class sets per project accent. Declared as literals so the
 * Tailwind compiler can see every class name (no dynamic interpolation).
 */
export const ACCENTS: Record<
  AccentKey,
  { dot: string; text: string; border: string; softBg: string; ring: string }
> = {
  sky: {
    dot: "bg-sky-400",
    text: "text-sky-400",
    border: "border-l-sky-400",
    softBg: "bg-sky-400/10",
    ring: "ring-sky-400/30",
  },
  violet: {
    dot: "bg-violet-400",
    text: "text-violet-400",
    border: "border-l-violet-400",
    softBg: "bg-violet-400/10",
    ring: "ring-violet-400/30",
  },
  teal: {
    dot: "bg-teal-400",
    text: "text-teal-400",
    border: "border-l-teal-400",
    softBg: "bg-teal-400/10",
    ring: "ring-teal-400/30",
  },
  amber: {
    dot: "bg-amber-400",
    text: "text-amber-400",
    border: "border-l-amber-400",
    softBg: "bg-amber-400/10",
    ring: "ring-amber-400/30",
  },
  rose: {
    dot: "bg-rose-400",
    text: "text-rose-400",
    border: "border-l-rose-400",
    softBg: "bg-rose-400/10",
    ring: "ring-rose-400/30",
  },
  lime: {
    dot: "bg-lime-400",
    text: "text-lime-400",
    border: "border-l-lime-400",
    softBg: "bg-lime-400/10",
    ring: "ring-lime-400/30",
  },
};

/**
 * Portfolio seed data. Replace endpoints, repo URLs, and local paths with
 * your real assets — `path` targets are resolved relative to $HOME.
 */
export const PROJECTS: Project[] = [
  {
    id: "atlas",
    name: "Atlas Storefront",
    type: "Web App",
    description: "Headless commerce front-end for the fabrication shop, incl. quote builder.",
    status: "online",
    endpoint: "https://atlas.forgeworks.dev",
    stack: ["React/Vite", "Node.js/Express", "PostgreSQL", "Docker", "Nginx", "Cloudflare"],
    accent: "sky",
    assets: [
      { label: "GitHub", kind: "url", target: "https://github.com/forgeworks/atlas-storefront", icon: "github" },
      { label: "Figma", kind: "url", target: "https://www.figma.com/design/atlas-storefront", icon: "figma" },
      { label: "Brand Kit", kind: "path", target: "ForgeAssets/atlas/brand-kit", icon: "brand" },
    ],
    defaultNote:
      "## Nginx routing\n- `/api` proxies to `atlas-api:4000`, **strip prefix** before upstream\n- TLS terminated at Cloudflare, origin cert in `/etc/nginx/certs`\n\n`docker compose -f deploy/compose.prod.yml up -d`",
  },
  {
    id: "forge-api",
    name: "Forge API Gateway",
    type: "API",
    description: "Unified REST gateway for orders, inventory, and machine job queues.",
    status: "online",
    endpoint: "https://api.forgeworks.dev",
    stack: ["Node.js/Express", "Redis", "PostgreSQL", "Docker", "Nginx"],
    accent: "violet",
    assets: [
      { label: "GitHub", kind: "url", target: "https://github.com/forgeworks/forge-api", icon: "github" },
      { label: "API Docs", kind: "url", target: "https://api.forgeworks.dev/docs", icon: "doc" },
      { label: "Postman", kind: "path", target: "ForgeAssets/forge-api/collections", icon: "folder" },
    ],
    defaultNote:
      "Rate limiter lives in `middleware/limiter.ts` — Redis bucket per API key.\n\n- [ ] rotate service tokens before next deploy",
  },
  {
    id: "signal-relay",
    name: "Signal Edge Relay",
    type: "Edge Service",
    description: "Cloudflare Worker relaying shop-floor sensor telemetry to the API.",
    status: "in-progress",
    endpoint: "https://relay.forgeworks.dev",
    stack: ["Cloudflare", "TypeScript", "Workers KV", "Durable Objects"],
    accent: "teal",
    assets: [
      { label: "GitHub", kind: "url", target: "https://github.com/forgeworks/signal-relay", icon: "github" },
      { label: "Wrangler Cfg", kind: "path", target: "dev/signal-relay/wrangler.toml", icon: "doc" },
    ],
    defaultNote:
      "DO migration pending: `SensorHub` class rename requires `new_classes` entry in wrangler.toml **before** deploy.",
  },
  {
    id: "plasma-signs",
    name: "CNC Plasma Sign Series",
    type: "Physical Fabrication",
    description: "Batch of 12 backlit steel signage panels — client: Harbor District Brewing.",
    status: "in-progress",
    stack: ["Fusion 360", "SheetCAM", "Plasma CNC", "Powder Coat"],
    accent: "amber",
    assets: [
      { label: ".DXF", kind: "path", target: "Fabrication/plasma-signs/harbor-panels-v4.dxf", icon: "dxf" },
      { label: "Figma", kind: "url", target: "https://www.figma.com/design/harbor-brewing-signage", icon: "figma" },
      { label: "Brand Kit", kind: "path", target: "ForgeAssets/harbor-brewing/brand-kit", icon: "brand" },
    ],
    defaultNote:
      "Kerf comp **0.06\"** on 14ga — v4 nest fits all 12 panels on three 4x8 sheets.\n\n- panels 1–4 cut ✓\n- powder: RAL 9005 matte",
  },
  {
    id: "pc-mounts",
    name: "Custom PC Wall Mounts",
    type: "Physical Fabrication",
    description: "Parametric printed wall-mount system for SFF builds; Etsy storefront batch.",
    status: "in-progress",
    stack: ["OnShape", "PETG", "Bambu X1C", "OrcaSlicer"],
    accent: "lime",
    assets: [
      { label: ".STL", kind: "path", target: "Fabrication/pc-mounts/mount-arm-v7.stl", icon: "stl" },
      { label: "GitHub", kind: "url", target: "https://github.com/forgeworks/pc-mount-parametrics", icon: "github" },
      { label: "Print Profiles", kind: "path", target: "Fabrication/pc-mounts/profiles", icon: "folder" },
    ],
    defaultNote:
      "v7 arm: 40% gyroid infill, 5 walls. GPU-side bracket still needs a **chamfer** on the cable channel.",
  },
  {
    id: "legacy-portal",
    name: "Legacy Client Portal",
    type: "Web App",
    description: "Deprecated invoicing portal — kept alive read-only until Q4 migration.",
    status: "offline",
    endpoint: "https://portal.legacy-forgeworks.dev",
    stack: ["PHP", "MySQL", "Apache", "DigitalOcean"],
    accent: "rose",
    assets: [
      { label: "GitHub", kind: "url", target: "https://github.com/forgeworks/legacy-portal", icon: "github" },
      { label: "DB Dumps", kind: "path", target: "Backups/legacy-portal", icon: "folder" },
    ],
    defaultNote: "Droplet powered down. Snapshot `legacy-portal-final-0621` retained; restore only for audit requests.",
  },
];

export const KANBAN_COLUMNS: { id: KanbanColumnId; title: string }[] = [
  { id: "backlog", title: "Backlog" },
  { id: "active", title: "In Progress" },
  { id: "review", title: "Review / QA" },
  { id: "done", title: "Done" },
];

export const INITIAL_TASKS: KanbanTask[] = [
  {
    id: "t1",
    projectId: "atlas",
    title: "Quote builder: multi-material line items",
    detail: "Support mixed steel/print quotes in a single cart.",
    priority: "high",
    kind: "feature",
    column: "active",
  },
  {
    id: "t2",
    projectId: "forge-api",
    title: "Fix 502s on webhook burst",
    detail: "Nginx upstream timeout during Stripe webhook storms.",
    priority: "high",
    kind: "bug",
    column: "active",
  },
  {
    id: "t3",
    projectId: "signal-relay",
    title: "Durable Object migration for SensorHub",
    priority: "high",
    kind: "chore",
    column: "backlog",
  },
  {
    id: "t4",
    projectId: "plasma-signs",
    title: "Cut panels 5–8, verify kerf on lettering",
    priority: "medium",
    kind: "feature",
    column: "backlog",
  },
  {
    id: "t5",
    projectId: "pc-mounts",
    title: "Chamfer cable channel on GPU bracket",
    priority: "medium",
    kind: "bug",
    column: "review",
  },
  {
    id: "t6",
    projectId: "atlas",
    title: "Image CDN: move renders to R2",
    priority: "low",
    kind: "chore",
    column: "backlog",
  },
  {
    id: "t7",
    projectId: "legacy-portal",
    title: "Export final invoice archive to cold storage",
    priority: "low",
    kind: "chore",
    column: "review",
  },
  {
    id: "t8",
    projectId: "forge-api",
    title: "Job queue metrics endpoint",
    detail: "Expose per-machine queue depth for the dashboard.",
    priority: "medium",
    kind: "feature",
    column: "done",
  },
];

/**
 * Baseline workstation snapshot. Real values fluctuate around this baseline
 * via the telemetry hook; swap in a Rust `sysinfo` command to go fully live.
 */
export const WORKSTATION_BASELINE: WorkstationSnapshot = {
  hostname: "forge-node-01",
  cpuModel: "Ryzen 9 7950X",
  cpuPct: 34,
  cpuCores: 32,
  memUsedGb: 21.4,
  memTotalGb: 64,
  gpuModel: "RTX 4090",
  gpuPct: 18,
  vramUsedGb: 9.6,
  vramTotalGb: 24,
  diskUsedGb: 1290,
  diskTotalGb: 2048,
  netUpMbps: 12,
  netDownMbps: 86,
  ollamaEndpoint: "http://127.0.0.1:11434",
  ollamaOnline: true,
  activeModel: "qwen2.5-coder:14b",
  models: [
    { name: "qwen2.5-coder:14b", params: "14B", quant: "Q4_K_M", vramGb: 9.2, state: "loaded" },
    { name: "llama3.1:8b", params: "8B", quant: "Q5_K_M", vramGb: 6.1, state: "available" },
    { name: "nomic-embed-text", params: "137M", quant: "F16", vramGb: 0.5, state: "available" },
    { name: "deepseek-r1:32b", params: "32B", quant: "Q4_K_M", vramGb: 19.8, state: "downloading" },
  ],
  workloads: [
    { name: "atlas-postgres", kind: "docker", detail: "postgres:16 · 5432", cpuPct: 2.1, memMb: 412, state: "running" },
    { name: "forge-api-dev", kind: "docker", detail: "node:22 · 4000", cpuPct: 6.4, memMb: 780, state: "running" },
    { name: "vite:atlas", kind: "process", detail: "dev server · 5173", cpuPct: 3.2, memMb: 310, state: "running" },
    { name: "orcaslicer", kind: "process", detail: "slicing mount-arm-v7", cpuPct: 22.5, memMb: 1650, state: "running" },
    { name: "nginx-local", kind: "service", detail: "reverse proxy · 80/443", cpuPct: 0.3, memMb: 24, state: "idle" },
  ],
};
