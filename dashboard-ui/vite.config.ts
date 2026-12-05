import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The built app is served by Drift under /__drift/.
// In dev (npm run dev:ui), API and WebSocket calls go to a running Drift on :4000.
export default defineConfig({
  base: "/__drift/",
  plugins: [react()],
  server: {
    proxy: {
      "/__drift/api": "http://localhost:4000",
      "/__drift/ws": { target: "ws://localhost:4000", ws: true },
    },
  },
});
