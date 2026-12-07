import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async ({ command }) => ({
  plugins: [react()],

  // The folder a dev server serves from (null in a build): a run on this project
  // from this dev server would reload the app with each landing (AM7.4).
  define: {
    // @ts-expect-error process is a nodejs global
    __WB_SOURCE_ROOT__: JSON.stringify(command === "serve" ? process.cwd() : null),
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    // 1430/1431 (not Tauri's default 1420/1421) so Workbench's dev server can
    // run alongside the popcorn app without a port clash.
    port: 1430,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1431,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
