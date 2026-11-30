import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**", "**/crates/**", "**/harmonyos/**"],
    },
  },
  build: {
    target: ["es2022", "chrome105", "safari15"],
    minify: !process.env.TAURI_ENV_DEBUG ? "esbuild" : false,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
    chunkSizeWarningLimit: 500,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules")) {
            if (id.includes("@xterm")) return "xterm";
            if (id.includes("lucide-react")) return "icons";
            if (id.includes("@tauri-apps")) return "tauri-vendor";
            if (id.includes("zustand") || id.includes("sonner")) return "state-vendor";
            if (id.includes("react-dom") || id.includes("/react/") || id.includes("\\react\\")) {
              return "react-vendor";
            }
          }
          return undefined;
        },
      },
    },
  },
});
