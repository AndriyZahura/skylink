import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // GitHub Pages serves the public page from /skylink/ (Lesson 12); locally it is /.
  base: process.env.VITE_BASE ?? "/",
  // MapLibre 6 loads its worker from a file next to its own module.
  // Vite's dependency pre-bundling moves the module and breaks that path.
  optimizeDeps: { exclude: ["maplibre-gl"] },
  server: { host: "127.0.0.1", port: 5173, strictPort: true }, // localhost only, like the bridge
});
