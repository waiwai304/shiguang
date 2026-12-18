import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "./index.css";
import { ConfirmProvider } from "./components/ui";
import { App } from "./App";
import { setupNative } from "./native";
import { Capacitor } from "@capacitor/core";
import { paintStoredTheme } from "./theme";
import { configurePlanService } from "../../shared/plan";
import { configureCloudService } from "../../shared/cloud";

// 套餐服务的三处地址：默认指向 api.ianit.top；.env.local 里给了值就覆盖（见 shared/plan.ts 的说明）
configurePlanService({
  ...(import.meta.env.VITE_PLAN_API_BASE ? { apiBase: import.meta.env.VITE_PLAN_API_BASE } : {}),
  ...(import.meta.env.VITE_PLAN_BUY_URL ? { buyUrl: import.meta.env.VITE_PLAN_BUY_URL } : {}),
  ...(import.meta.env.VITE_PLAN_MODEL_BASE ? { modelBase: import.meta.env.VITE_PLAN_MODEL_BASE } : {}),
});

// 云端备份服务的地址：同一个站点的 /api/backup（见 shared/cloud.ts 的说明）
configureCloudService({
  ...(import.meta.env.VITE_CLOUD_API_BASE ? { apiBase: import.meta.env.VITE_CLOUD_API_BASE } : {}),
});

// 越早越好：先把上次的主题涂上，页面出现时就已经是对的颜色
paintStoredTheme();

// 装成应用后，这里接上系统通知、原生网络通道等；在浏览器里它什么都不做
void setupNative().catch((err) => console.error("原生能力初始化失败", err));

// 在浏览器里（iPhone 加到主屏幕、电脑上）注册离线缓存：断网也能打开。装成安卓应用后不需要
if ("serviceWorker" in navigator && !Capacitor.isNativePlatform()) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("./sw.js").catch(() => undefined);
  });
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      refetchOnWindowFocus: true,
      // 数据就在本机，读失败不是网络抖动，重试没有意义
      retry: false,
    },
  },
});

// 每次写入之后本地数据层会发出这个事件：让所有查询重新读一遍，界面上看到的就是刚写进去的
document.addEventListener("shiguang:data-changed", () => {
  void queryClient.invalidateQueries();
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ConfirmProvider>
        <App />
      </ConfirmProvider>
    </QueryClientProvider>
  </StrictMode>,
);
