import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Vite config tuned for a Tauri v2 webview host.
// https://v2.tauri.app/start/frontend/vite/
export default defineConfig({
  plugins: [react(), tailwindcss()],

  // Tauri CLI owns the terminal; don't let Vite wipe Rust build errors.
  clearScreen: false,

  server: {
    port: 5173,
    strictPort: true,
    watch: {
      // The Rust workspace is rebuilt by `tauri dev`, not Vite.
      ignored: ["**/src-tauri/**"],
    },
  },

  // Only expose env vars intended for the frontend or the Tauri CLI.
  envPrefix: ["VITE_", "TAURI_ENV_"],

  build: {
    // Tauri ships its own webview: Chromium on Windows/Linux, WebKit on macOS.
    target: ["es2021", "chrome100", "safari15"],
    minify: "esbuild",
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
});
