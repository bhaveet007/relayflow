import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig(({ mode }) => ({
  root: "web",
  plugins: [react()],
  define: { __SERVER__: JSON.stringify(mode === "server") },
  build: { outDir: "dist", emptyOutDir: true, target: "es2022", assetsInlineLimit: 0 },
  worker: { format: "es" },
  ...(mode === "server" ? { server: { proxy: { "/api": "http://127.0.0.1:8787" } } } : {}),
}));
