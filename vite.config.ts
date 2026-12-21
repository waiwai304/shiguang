import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { presetThemesCss } from "./shared/themes";

const here = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));

/**
 * 各套主题的 CSS 是从 shared/themes.ts 生成的，写进 index.html 的头部：页面一出来就是对的颜色，不用等脚本跑起来。
 * 开发（vite dev）和构建（vite build）都会经过这里
 */
const themeCss = (): Plugin => ({
  name: "shiguang-theme-css",
  transformIndexHtml: () => [{ tag: "style", children: presetThemesCss(), injectTo: "head" }],
});

export default defineConfig({
  root: here("web"),
  // 相对路径：打包出来的页面在手机应用里是从本地加载的
  base: "./",
  // .env 放在项目根目录（默认会去 root，也就是 web/ 下面找）。套餐服务的三处地址从这里读，见 shared/plan.ts
  envDir: here("."),
  plugins: [react(), tailwindcss(), themeCss()],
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
