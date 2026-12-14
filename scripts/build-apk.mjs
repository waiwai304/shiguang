// 打安卓安装包：检查 → 构建网页包 → 同步进安卓工程 → 复制到构建目录编译 → 核对清单、架构和签名 → 把签好名的两个 APK 放到 release/。
// 按处理器架构拆成了两个包：64 位的（现在的手机）和 32 位的（老手机）。
// 编译不在项目目录里进行：Gradle 的中间文件很大，放到单独的构建目录里去。
// 用法：npm run apk（只在 Windows 上跑：用的是 robocopy 和 gradlew.bat）
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkApkCode } from "./check-apk-code.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const fail = (message) => {
  console.error(`\n${message}`);
  process.exit(1);
};

if (process.platform !== "win32") fail("这个打包脚本用的是 Windows 上的 robocopy 和 gradlew.bat。别的系统请到 android/ 目录里直接运行 gradlew assembleRelease。");

// 工具链放在哪：先看环境变量 JAVA_HOME / ANDROID_HOME / SHIGUANG_BUILD，再看项目根目录的 build-local.json
// （{ "build", "javaHome", "sdk", "mirrors" }，这个文件不进仓库），都没有时构建目录落在系统临时目录下。
let local = {};
if (existsSync(path.join(root, "build-local.json"))) {
  try {
    local = JSON.parse(readFileSync(path.join(root, "build-local.json"), "utf8"));
  } catch {
    fail("项目根目录的 build-local.json 不是合法的 JSON。");
  }
}
const BUILD = (process.env.SHIGUANG_BUILD || local.build || path.join(os.tmpdir(), "shiguang-build")).replace(/\\/g, "/");
const hasJava = (dir) => !!dir && existsSync(path.join(dir, "bin", "java.exe"));
const JAVA_HOME = [process.env.JAVA_HOME, local.javaHome].find(hasJava);
const SDK = (process.env.ANDROID_HOME || local.sdk || "").replace(/\\/g, "/");
// 国内网络下 Gradle 发行包和依赖库走镜像：build-local.json 里写 "mirrors": true，或者设环境变量 SHIGUANG_MIRRORS=1
const MIRRORS = process.env.SHIGUANG_MIRRORS ? process.env.SHIGUANG_MIRRORS !== "0" : local.mirrors === true;
// 只要发行包的镜像；环境变量设成空字符串就不用
const DIST_MIRROR = process.env.GRADLE_DISTRIBUTION_MIRROR ?? (MIRRORS ? "https://mirrors.cloud.tencent.com/gradle" : "");

if (!JAVA_HOME || !existsSync(path.join(SDK, "platforms"))) {
  fail(`没有找到工具链：JDK（${JAVA_HOME || "缺"}）、Android SDK（${SDK || "缺"}${SDK && existsSync(path.join(SDK, "platforms")) ? "" : "，缺"}）。设好环境变量 JAVA_HOME 和 ANDROID_HOME，或者在项目根目录写一份 build-local.json。`);
}

/** 跑一条命令，失败就停在这里 */
function run(label, command, options = {}) {
  console.log(`\n── ${label}`);
  const result = spawnSync(command, { stdio: "inherit", shell: true, ...options });
  if (result.status !== 0) fail(`“${label}”没有完成（退出码 ${result.status}）。`);
}

const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const copy = path.resolve(BUILD, "project");
const android = path.join(copy, "android");
const release = path.join(root, "release");
const env = {
  ...process.env,
  JAVA_HOME,
  ANDROID_HOME: SDK,
  ANDROID_SDK_ROOT: SDK,
  ANDROID_USER_HOME: `${BUILD}/android-user`,
  GRADLE_USER_HOME: `${BUILD}/gradle`,
  TMP: `${BUILD}/tmp`,
  TEMP: `${BUILD}/tmp`,
};

run("检查类型和回归测试", "npm run check", { cwd: root });
run("构建网页包", "npm run build", { cwd: root });
run("同步进安卓工程", "npx cap sync android", { cwd: root });

for (const dir of [copy, release, `${BUILD}/tmp`, `${BUILD}/android-user`]) mkdirSync(dir, { recursive: true });

console.log("\n── 复制到构建目录");
const mirrored = spawnSync(`robocopy "${root}" "${copy}" /E /XJ /NFL /NDL /NP /R:1 /W:1 /XD demo-shots .gradle .git "${release}" "${path.join(root, "android", "build")}" "${path.join(root, "android", "app", "build")}"`, { stdio: "inherit", shell: true });
// robocopy 用 0–7 表示成功，8 以上才是出错
if ((mirrored.status ?? 8) > 7) fail(`复制没有完成（退出码 ${mirrored.status}）。`);

// 同步已删除的 Java 源码和带内容哈希的网页文件，防止旧版本的文件混进新包。
const sourceTree = path.join(root, "android", "app", "src");
const buildTree = path.join(android, "app", "src");
const expectedTree = path.join(realpathSync(copy), "android", "app", "src");
const resolvedTree = realpathSync(buildTree);
if (resolvedTree.toLowerCase() !== expectedTree.toLowerCase() || resolvedTree.toLowerCase() === realpathSync(sourceTree).toLowerCase()) {
  fail(`安卓源码镜像的目标不是独立构建副本：${resolvedTree}`);
}
const sources = spawnSync(`robocopy "${sourceTree}" "${resolvedTree}" /MIR /XJ /NFL /NDL /NP /R:1 /W:1`, { stdio: "inherit", shell: true });
if ((sources.status ?? 8) > 7) fail(`同步安卓源码没有完成（退出码 ${sources.status}）。`);

// 构建目录里的两处本机配置：SDK 的位置，以及 Gradle 发行包走镜像
writeFileSync(path.join(android, "local.properties"), `sdk.dir=${SDK}\n`);
const wrapper = path.join(android, "gradle", "wrapper", "gradle-wrapper.properties");
const distribution = readFileSync(wrapper, "utf8").match(/^distributionUrl=https\\:\/\/.*?\/(gradle-[\d.]+-(?:all|bin)\.zip)$/m);
if (DIST_MIRROR && distribution) {
  const name = distribution[1].replace("-all.zip", "-bin.zip");
  writeFileSync(wrapper, readFileSync(wrapper, "utf8").replace(/^distributionUrl=.*$/m, `distributionUrl=https\\://${DIST_MIRROR.replace(/^https?:\/\//, "")}/${name}`));
}

// 依赖库的镜像放在 Gradle 用户目录的 init.d 里，不改动工程本身
const mirrors = `${BUILD}/gradle/init.d/mirrors.gradle`;
if (MIRRORS && !existsSync(mirrors)) {
  mkdirSync(path.dirname(mirrors), { recursive: true });
  writeFileSync(
    mirrors,
    `// 国内网络访问 Maven Central 不稳定：所有构建先走国内镜像，官方仓库兜底。
def mirrors = {
    maven { url 'https://maven.aliyun.com/repository/google' }
    maven { url 'https://maven.aliyun.com/repository/public' }
    maven { url 'https://maven.aliyun.com/repository/gradle-plugin' }
    google()
    mavenCentral()
    gradlePluginPortal()
}
settingsEvaluated { settings ->
    settings.pluginManagement.repositories(mirrors)
    settings.dependencyResolutionManagement.repositories(mirrors)
}
allprojects {
    buildscript.repositories(mirrors)
    repositories(mirrors)
}
`,
  );
}

// 离线识别的模型不在代码仓库里（68 MB 的第三方文件）。没下载也能打包，只是包里没有“离线识别”这一条路
const modelBundled = existsSync(path.join(root, "android", "app", "src", "main", "assets", "models", "vosk-model-small-cn-0.22", "am", "final.mdl"));
console.log(modelBundled ? "\n离线识别模型：带上了" : "\n离线识别模型：没有下载，这个包里没有离线语音识别。想要的话先运行 npm run model，再重新打包");

run("编译并签名（assembleRelease）", "gradlew.bat assembleRelease --console=plain", { cwd: android, env });

const buildTools = path.join(SDK, "build-tools");
const sdkTools = readdirSync(buildTools)
  .sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
  .map((version) => path.join(buildTools, version))
  .find((dir) => existsSync(path.join(dir, "aapt2.exe")) && existsSync(path.join(dir, "apksigner.bat")));
if (!sdkTools) fail("找不到用于验证 APK 的 aapt2 和 apksigner。");
const aapt2 = path.join(sdkTools, "aapt2.exe");

// 按架构拆成的两个包（android/app/build.gradle 的 splits）。64 位的给现在的手机，是主包；32 位的给老手机
const packages = [
  { abi: "arm64-v8a", file: `shiguang-${pkg.version}.apk`, label: "64 位" },
  { abi: "armeabi-v7a", file: `shiguang-${pkg.version}-32bit.apk`, label: "32 位" },
];
for (const { abi, file, label } of packages) {
  const built = path.join(android, "app", "build", "outputs", "apk", "release", `app-${abi}-release.apk`);
  if (!existsSync(built)) fail(`没有找到编译结果 ${built}。签名信息在 android/keystore/keystore.properties，缺了它打出来的是未签名的包。`);

  // 校验合并后的清单、架构和签名，只有通过才复制到 release。
  const manifest = spawnSync(aapt2, ["dump", "xmltree", "--file", "AndroidManifest.xml", built], { encoding: "utf8", env });
  if (manifest.status !== 0) fail(`无法读取 APK 清单：${manifest.stderr || manifest.error?.message || manifest.status}`);
  const forbidden = manifest.stdout.match(/SYSTEM_ALERT_WINDOW|FOREGROUND_SERVICE_MEDIA_PROJECTION|BIND_NOTIFICATION_LISTENER_SERVICE|BIND_ACCESSIBILITY_SERVICE|PACKAGE_USAGE_STATS|REQUEST_IGNORE_BATTERY_OPTIMIZATIONS|FloatingBall|NotificationWatch|NotificationListenerService|mediaProjection|QUERY_ALL_PACKAGES/);
  if (forbidden) fail(`APK 清单包含已移除或禁止使用的权限或服务：${forbidden[0]}`);

  const badging = spawnSync(aapt2, ["dump", "badging", built], { encoding: "utf8", env });
  const native = (badging.stdout ?? "").match(/^native-code: (.*)$/m)?.[1].replaceAll("'", "");
  if (badging.status !== 0 || native !== abi) fail(`APK 里应该只带 ${abi} 一种架构的原生库，读到的是 ${native || "空"}。`);

  if (badging.stdout.includes("provides-component:'notification-listener'")) fail("APK 仍提供通知监听服务。");
  const { dex, scripts } = checkApkCode(built);
  console.log(`${label}包已检查 ${dex} 个 DEX、${scripts} 个网页脚本，未发现已移除的跨应用功能标记。`);

  const verify = spawnSync(`"${path.join(sdkTools, "apksigner.bat")}" verify --min-sdk-version 23 --print-certs -v "${built}"`, { encoding: "utf8", shell: true, env });
  const fingerprint = (verify.stdout ?? "").match(/certificate SHA-256 digest: ([0-9a-fA-F]+)/);
  if (verify.status !== 0 || !fingerprint || ![1, 2, 3].every((version) => new RegExp(`Verified using v${version} scheme [^\\n]+: true`).test(verify.stdout))) {
    fail(`APK 签名校验未通过：${verify.stdout || verify.stderr || verify.error?.message || verify.status}`);
  }
  const target = path.join(release, file);
  copyFileSync(built, target);
  console.log(`\n安装包（${label}）：${target}  ${(statSync(target).size / 1048576).toFixed(1)} MB`);
  console.log(`v1、v2、v3 签名有效，证书指纹 ${fingerprint[1]}`);
}
