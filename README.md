# The Forge — Command Center

A lightweight Tauri v2 desktop dashboard that acts as a unified control plane for a
multi-disciplinary developer/fabricator: web apps, APIs, edge services, and physical
fabrication jobs, all on one glanceable screen.

![stack](https://img.shields.io/badge/stack-Tauri%202%20·%20React%2018%20·%20Vite%206%20·%20TypeScript%20·%20Tailwind%204-0f172a)

## Modules

| Module | What it does |
| --- | --- |
| **Monitored Portfolio** | Interactive project cards: type, live status badge (Online / Offline / In Progress), infrastructure stack badges, and an **Asset Manifest** whose buttons open URLs in the system browser or local files (`.stl`, `.dxf`, brand kits…) via Tauri's opener plugin. |
| **Live Uptime Monitor** | Polls every monitored endpoint on a 15s sweep. Inside Tauri, a native Rust `check_endpoint` command performs a DNS + TCP connect probe (immune to webview CORS) and reports latency in ms; per-card latency sparklines and a **Global Infrastructure Health** widget summarize uptime %, active deployments, and average latency. |
| **Unified Command Board** | Cross-project Kanban (Backlog → In Progress → Review → Done). Task cards are color-coded by parent project; add/move/delete persists to `localStorage`. Each project card also carries an expandable **Context Scratchpad** with Markdown support (bold, italic, code, links, lists, checkboxes) for instant context-switch recovery. |
| **Local Node Monitor** | Workstation side-panel: CPU/RAM/GPU/VRAM/disk meters, network throughput, local dev workloads (containers, dev servers, slicers), and local LLM state (Ollama endpoint, loaded models, quantization, VRAM footprint). |

## Architecture

```
src/
  types.ts       Data models (Project, EndpointHealth, KanbanTask, WorkstationSnapshot…)
  data.ts        Seed portfolio, accent palette, workstation baseline — edit this first
  App.tsx        Full UI: views, polling hooks, Kanban, scratchpads, workstation panel
  index.css      Tailwind v4 theme, deep-space background, slim scrollbars
src-tauri/
  src/lib.rs     `check_endpoint` command: dependency-free TCP latency probe (+ tests)
  tauri.conf.json  1280×800 window, dark theme, strict CSP
  capabilities/default.json  opener perms: any URL, paths scoped to $HOME/**
```

- **Native bridge fallbacks:** every Tauri call is gated on `isTauri()`, so `npm run dev`
  in a plain browser still runs the full UI with simulated probe results.
- **Persistence:** Kanban board (`forge.board.v1`) and per-project notes
  (`forge.note.<id>`) live in `localStorage`.
- **No heavy deps:** the only runtime packages are React and the Tauri API/opener —
  icons are inline SVG, the Markdown renderer is ~100 lines, charts are raw SVG.

## Getting started

```bash
npm install

# Full desktop app (requires Rust toolchain + Tauri v2 prerequisites)
npm run tauri dev

# Frontend-only preview in a browser (probes are simulated)
npm run dev

# Release bundles (.deb/.rpm/.dmg/.msi per platform)
npm run tauri build
```

Rust unit tests for the endpoint parser: `cd src-tauri && cargo test`.

## Make it yours

1. Edit `src/data.ts` — replace the seed projects, endpoints, repo URLs, and asset
   paths (path assets resolve relative to your home directory).
2. Adjust the poll cadence via `POLL_INTERVAL_MS` in `src/App.tsx`.
3. To feed real hardware telemetry, add a Rust command backed by the `sysinfo` crate
   and return a `WorkstationSnapshot` — the UI already consumes that interface.
