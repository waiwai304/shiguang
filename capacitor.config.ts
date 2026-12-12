import type { CapacitorConfig } from "@capacitor/cli";

// 装成安卓应用时的外壳配置。页面在 dist/ 里，由应用自带的 WebView 加载，不需要服务器。
const config: CapacitorConfig = {
  appId: "app.shiguang.assistant",
  appName: "拾光",
  webDir: "dist",
  // 正式包里不打原生层的日志
  loggingBehavior: "none",
  android: {
    // 页面的底色（白色）。应用里可以选深色主题，页面自己会涂成黑色
    backgroundColor: "#ffffff",
    zoomEnabled: false,
  },
  plugins: {
    SystemBars: {
      // 状态栏和导航栏的留白交给 Capacitor：新一点的 WebView 用页面里的 env(safe-area-inset-*)，旧的由原生层垫边
      insetsHandling: "native",
      initialViewportFitValueHint: "cover",
      // 启动时系统栏图标先跟着系统；页面读出设置里的主题后，会按应用的主题再设一次（web/src/theme.ts）
      style: "DEFAULT",
    },
    LocalNotifications: {
      // 通知栏左上角的小图标：单色的“日出”标志，和桌面图标对得上
      smallIcon: "ic_stat_shiguang",
      iconColor: "#c8553d",
    },
  },
};

export default config;
