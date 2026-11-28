import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
export default defineConfig({
  root: "client",
  plugins: [react()],
  resolve: { alias: { "@shared": resolve("shared") } },
  build: { outDir: "../dist/client", emptyOutDir: true },
});
