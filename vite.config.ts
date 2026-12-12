import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const here = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

export default defineConfig({
  root: here("web"),
  // 相对路径：打包出来的页面在手机应用里是从本地加载的
  base: "./",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: here("dist"),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5173,
    fs: {
      allow: [here(".")],
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 5180,
    strictPort: true,
  },
});
