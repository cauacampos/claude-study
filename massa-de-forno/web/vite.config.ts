import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// A API (pasta ../) roda em outra porta e não tem CORS: o Vite repassa /api/* para ela.
const API_URL = process.env.API_URL ?? "http://localhost:3000";
const proxy = {
  "/api": {
    target: API_URL,
    changeOrigin: true,
    rewrite: (path: string) => path.replace(/^\/api/, ""),
  },
};

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy },
  preview: { port: 4173, proxy },
});
