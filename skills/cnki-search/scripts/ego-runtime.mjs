/**
 * 跨平台 ego-browser (ego lite) 共享运行时底座（零 npm 依赖，Node.js >= 18）。
 *
 * 实证设计要点：
 * - Windows CVE-2024-27980 & Node 24 适配：.exe 直接 shell:false 调用；.cmd/.bat 通过 cmd.exe /d /s /c 严格引号包裹调用，避免含空格路径断裂及 DEP0190 警告。
 * - Windows PATH 兜底探测：自动探测 %USERPROFILE%\.local\share\ego\active_version_dir 等默认安装目录，安装后未重启终端亦可就绪。
 * - Windows PowerShell 编码兼容：智能读取 UTF-8、UTF-8 BOM 及 UTF-16 LE/BE BOM 文件（兼容 PowerShell 5.1 重定向与 Set-Content）。
 * - 纯 ASCII 往返通道：输入脚本与输出 JSON 均将非 ASCII 字符转为 \uXXXX，免疫 Windows CP936/CP437 乱码。
 * - DOM 就绪等待（waitForDomReady）：防止 ego-browser page.goto 在 readyState=loading 且 document.body=null 时提前返回导致脚本崩溃。
 * - 腾讯滑块真实可见性过滤：排除 y=-1000000 / opacity=0 的预加载隐藏容器（PKULaw 与 CNKI 通用）。
 * - 跨平台文件名与 Windows 保留设备名 / MAX_PATH (260 字符) 严格防溢出保护。
 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const RESULT_MARKER = "__EGO_TOOLBOX_RESULT_JSON__";

export function toAsciiEscaped(str) {
  return String(str).replace(/[\u0080-\uffff]/g, (ch) => {
    return "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0");
  });
}

/**
 * 智能读取文本文件：自动识别并剥离 UTF-8 BOM、UTF-16 LE BOM、UTF-16 BE BOM
 * （兼容 Windows PowerShell 5.1 的 `>` 重定向与 `Out-File -Encoding utf8`）。
 */
export function readTextFileSmart(filePath) {
  const buf = fs.readFileSync(path.resolve(filePath));
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString("utf16le");
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.allocUnsafe(buf.length - 2);
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    return swapped.toString("utf16le");
  }
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return buf.subarray(3).toString("utf8");
  }
  return buf.toString("utf8").replace(/^\uFEFF/, "");
}

export function parseBool(v, defaultVal) {
  if (v === undefined) return defaultVal;
  if (typeof v === "boolean") return v;
  const s = String(v).toLowerCase();
  if (["true", "1", "yes", "y"].includes(s)) return true;
  if (["false", "0", "no", "n"].includes(s)) return false;
  return defaultVal;
}

export function parseIntOpt(v, defaultVal, flagName) {
  if (v === undefined || v === null || v === "") return defaultVal;
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n)) {
    throw new Error(`选项 --${flagName} 需要整数值，收到: ${v}`);
  }
  return n;
}

export function parseCliArgs(argv, usage, { multiFlags = [], boolFlags = ["keep-space", "help"] } = {}) {
  const args = argv.slice(2);
  if (args.length === 0 || args[0] === "-h" || args[0] === "--help") {
    console.log(usage);
    process.exit(0);
  }
  const cmd = args[0];
  const multiSet = new Set(multiFlags);
  const boolSet = new Set(boolFlags);
  const opts = {};
  for (const mf of multiSet) {
    opts[mf] = [];
  }

  for (let i = 1; i < args.length; i++) {
    const token = args[i];
    if (!token.startsWith("--")) {
      throw new Error(`无法识别的位置参数: ${token}`);
    }
    const eqIdx = token.indexOf("=");
    let key, val;
    if (eqIdx !== -1) {
      key = token.slice(2, eqIdx);
      val = token.slice(eqIdx + 1);
    } else {
      key = token.slice(2);
      if (boolSet.has(key)) {
        val = true;
      } else {
        if (i + 1 >= args.length) {
          throw new Error(`选项 --${key} 缺少参数值`);
        }
        val = args[++i];
      }
    }
    if (key === "help") {
      console.log(usage);
      process.exit(0);
    }
    if (multiSet.has(key)) {
      opts[key].push(val);
    } else {
      opts[key] = val;
    }
  }
  return { cmd, opts };
}

export function loadUrlsFromOpts(urls = [], urlsFile = null) {
  const list = [...urls];
  if (urlsFile) {
    const raw = readTextFileSmart(urlsFile).trim();
    if (raw.startsWith("[") || raw.startsWith("{")) {
      const parsed = JSON.parse(raw);
      const arr = Array.isArray(parsed) ? parsed : parsed.rows || parsed.items || parsed.urls || [];
      for (const item of arr) {
        if (typeof item === "string" && item.startsWith("http")) list.push(item);
        else if (item?.href) list.push(item.href);
        else if (item?.url) list.push(item.url);
      }
    } else {
      for (const line of raw.split(/\r?\n/)) {
        const s = line.trim();
        if (s.startsWith("http")) list.push(s);
      }
    }
  }
  return [...new Set(list)];
}

export function getInstallGuidance(platform = process.platform) {
  if (platform === "win32") {
    return {
      actionRequired: "INSTALL_EGO_LITE",
      url: "https://lite.ego.app/",
      steps: [
        "1. 访问 https://lite.ego.app/ 下载并运行 Windows 安装包（如遇 SmartScreen 提示，点“更多信息”→“仍要运行”）。",
        "2. 打开 ego lite 并完成首次 Onboarding（该步骤会将 ego-browser 注册到系统 PATH，默认位于 %USERPROFILE%\\.local\\share\\ego\\active_version_dir）。",
        "3. 关闭并重新打开终端/IDE 使新的 PATH 生效，然后在 PowerShell 运行 `Get-Command ego-browser` 或在 cmd 运行 `where ego-browser` 确认就绪。",
      ],
    };
  }
  if (platform === "darwin") {
    return {
      actionRequired: "INSTALL_EGO_LITE",
      url: "https://lite.ego.app/",
      steps: [
        "1. 访问 https://lite.ego.app/ 下载并安装 macOS 版 ego lite。",
        "2. 打开 ego lite 并完成首次 Onboarding（通常将 ego-browser 注册到 ~/.local/bin）。",
        "3. 如终端仍提示找不到命令，请将 `~/.local/bin` 加入 PATH（`export PATH=\"$HOME/.local/bin:$PATH\"`）后重试。",
      ],
    };
  }
  return {
    actionRequired: "UNSUPPORTED_PLATFORM",
    url: "https://lite.ego.app/",
    steps: [
      `当前平台 (${platform}) 暂无 ego lite 官方安装包，请访问 https://lite.ego.app/ 查看最新平台支持情况。`,
    ],
  };
}

function findCommandOnSystem(baseName, extraFallbacks = []) {
  const isWin = process.platform === "win32";
  const pathEnv = process.env.PATH || process.env.Path || "";
  const dirs = pathEnv
    .split(path.delimiter)
    .map((d) => d.trim().replace(/^"(.*)"$/, "$1"))
    .filter(Boolean);

  if (isWin) {
    const candidates = [`${baseName}.exe`, `${baseName}.cmd`, `${baseName}.bat`];
    for (const dir of dirs) {
      for (const name of candidates) {
        const full = path.join(dir, name);
        try {
          if (fs.existsSync(full) && fs.statSync(full).isFile()) {
            return { found: true, binPath: full, needsShell: /\.(cmd|bat)$/i.test(full) };
          }
        } catch {
          // ignore
        }
      }
    }
    const whereRes = spawnSync("where.exe", [baseName], { encoding: "utf8", windowsHide: true });
    if (whereRes.status === 0 && whereRes.stdout) {
      const lines = whereRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const preferred = lines.find((l) => /\.exe$/i.test(l)) || lines[0];
      if (preferred) {
        return { found: true, binPath: preferred, needsShell: /\.(cmd|bat)$/i.test(preferred) };
      }
    }
    for (const fb of extraFallbacks) {
      const fbCandidates = /\.(exe|cmd|bat)$/i.test(fb) ? [fb] : [`${fb}.exe`, `${fb}.cmd`, `${fb}.bat`, fb];
      for (const full of fbCandidates) {
        try {
          if (fs.existsSync(full) && fs.statSync(full).isFile()) {
            return {
              found: true,
              binPath: full,
              needsShell: /\.(cmd|bat)$/i.test(full),
              fallbackLocalBin: true,
            };
          }
        } catch {
          // ignore
        }
      }
    }
    return { found: false, binPath: null, needsShell: false };
  }

  for (const dir of dirs) {
    const full = path.join(dir, baseName);
    try {
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        return { found: true, binPath: full, needsShell: false };
      }
    } catch {
      // ignore
    }
  }
  for (const fb of extraFallbacks) {
    try {
      if (fs.existsSync(fb) && fs.statSync(fb).isFile()) {
        return { found: true, binPath: fb, needsShell: false, fallbackLocalBin: true };
      }
    } catch {
      // ignore
    }
  }
  return { found: false, binPath: null, needsShell: false };
}

export function resolveEgoBrowserBin() {
  const home = os.homedir();
  const fallbacks = [
    path.join(home, ".local", "share", "ego", "active_version_dir", "ego-browser"),
    path.join(home, ".local", "bin", "ego-browser"),
  ];
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    fallbacks.push(path.join(process.env.LOCALAPPDATA, "ego", "active_version_dir", "ego-browser"));
  }
  return findCommandOnSystem("ego-browser", fallbacks);
}

export function resolveZoteroMcpStatus() {
  const home = os.homedir();
  const zoteroBin = findCommandOnSystem("zotero-mcp", [
    path.join(home, ".local", "bin", "zotero-mcp"),
  ]);
  const uvxBin = findCommandOnSystem("uvx", [
    path.join(home, ".local", "bin", "uvx"),
  ]);
  const desktop = resolveZoteroDesktopApp();
  return {
    optional: true,
    zoteroMcpFound: zoteroBin.found,
    zoteroMcpPath: zoteroBin.binPath,
    uvxFound: uvxBin.found,
    zoteroDesktopInstalled: desktop.found,
    zoteroDesktopPath: desktop.appPath,
    recommendation: zoteroBin.found
      ? "已检测到 zotero-mcp，推荐在 MCP 配置中启用（ZOTERO_LOCAL=true），并确认已在 Zotero 设置 → 高级中手动勾选「允许此计算机上的其他应用程序与 Zotero 通讯」（可用于 http://localhost:23119/api/）；调用前运行 `ensure-zotero` 自动确保 Zotero 后台就绪。"
      : "未检测到 zotero-mcp（可选增强）。未安装时将自动导出标准 .ris/.bib 书目文件；如需一键入库 Zotero，请先在 Zotero 设置 → 高级中手动勾选「允许此计算机上的其他应用程序与 Zotero 通讯」（可用于 http://localhost:23119/api/），再运行 `uv tool install zotero-mcp` 并配置本地 Zotero MCP（首次写入时在 Zotero 弹窗点「始终允许」）。",
  };
}

export function resolveZoteroDesktopApp() {
  const platform = process.platform;
  const home = os.homedir();
  const envPath = process.env.ZOTERO_APP_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) {
    return { found: true, appPath: envPath, platform };
  }
  if (platform === "darwin") {
    const candidates = [
      "/Applications/Zotero.app",
      path.join(home, "Applications", "Zotero.app"),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return { found: true, appPath: c, platform };
    }
    return { found: false, appPath: null, platform };
  }
  if (platform === "win32") {
    const candidates = [
      process.env.ProgramFiles ? path.join(process.env.ProgramFiles, "Zotero", "zotero.exe") : null,
      process.env["ProgramFiles(x86)"] ? path.join(process.env["ProgramFiles(x86)"], "Zotero", "zotero.exe") : null,
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Zotero", "zotero.exe") : null,
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Programs", "Zotero", "zotero.exe") : null,
    ].filter(Boolean);
    for (const c of candidates) {
      try {
        if (fs.existsSync(c) && fs.statSync(c).isFile()) {
          return { found: true, appPath: c, platform };
        }
      } catch {
        // ignore
      }
    }
    const onPath = findCommandOnSystem("zotero");
    if (onPath.found) return { found: true, appPath: onPath.binPath, platform };
    return { found: false, appPath: null, platform };
  }
  const onPath = findCommandOnSystem("zotero", [
    "/usr/bin/zotero",
    path.join(home, "Zotero", "zotero"),
  ]);
  if (onPath.found) return { found: true, appPath: onPath.binPath, platform };
  return { found: false, appPath: null, platform };
}

export async function probeZoteroLocalApi(timeoutMs = 1800) {
  const base = "http://127.0.0.1:23119";
  let pingStatus = null;
  let apiStatus = null;
  try {
    const pingRes = await fetch(`${base}/connector/ping`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    pingStatus = pingRes.status;
    if (pingRes.status !== 200) {
      return { running: false, localApiEnabled: false, pingStatus, apiStatus };
    }
  } catch {
    return { running: false, localApiEnabled: false, pingStatus, apiStatus };
  }
  try {
    const apiRes = await fetch(`${base}/api/users/0/collections?limit=1`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    apiStatus = apiRes.status;
    return { running: true, localApiEnabled: apiRes.status === 200, pingStatus, apiStatus };
  } catch {
    return { running: true, localApiEnabled: false, pingStatus, apiStatus };
  }
}

export async function ensureZoteroRunning({ timeoutMs = 25000, autoStart = true } = {}) {
  const desktop = resolveZoteroDesktopApp();
  const initial = await probeZoteroLocalApi(1800);
  if (initial.running && initial.localApiEnabled) {
    return {
      ok: true,
      alreadyRunning: true,
      running: true,
      launched: false,
      localApiEnabled: true,
      appPath: desktop.appPath,
      waitedMs: 0,
      message: "Zotero 已在运行且本地 API 就绪，可直接调用 zotero-mcp。",
    };
  }
  if (initial.running && !initial.localApiEnabled) {
    return {
      ok: false,
      alreadyRunning: true,
      running: true,
      launched: false,
      localApiEnabled: false,
      apiStatus: initial.apiStatus,
      appPath: desktop.appPath,
      waitedMs: 0,
      actionRequired: "ENABLE_ZOTERO_LOCAL_API",
      message: `Zotero 已在运行，但本地 API 不可访问（HTTP ${initial.apiStatus ?? "ERR"}）。请手动打开 Zotero 设置 → 高级，勾选「允许此计算机上的其他应用程序与 Zotero 通讯」（可用于 http://localhost:23119/api/）。`,
    };
  }
  if (!autoStart) {
    return {
      ok: false,
      alreadyRunning: false,
      running: false,
      launched: false,
      localApiEnabled: false,
      appPath: desktop.appPath,
      waitedMs: 0,
      actionRequired: desktop.found ? "START_ZOTERO" : "INSTALL_ZOTERO",
      message: desktop.found
        ? "Zotero 当前未运行（已指定 --no-start，未自动启动）。"
        : "未检测到本机安装 Zotero，请先前往 https://www.zotero.org/ 安装 Zotero 7+。",
    };
  }
  if (!desktop.found) {
    return {
      ok: false,
      alreadyRunning: false,
      running: false,
      launched: false,
      localApiEnabled: false,
      appPath: null,
      waitedMs: 0,
      actionRequired: "INSTALL_ZOTERO",
      downloadUrl: "https://www.zotero.org/",
      message: "未检测到本机安装 Zotero（可通过环境变量 ZOTERO_APP_PATH 指定路径），请先前往 https://www.zotero.org/ 安装 Zotero 7+。",
    };
  }

  let launchError = null;
  try {
    let child;
    if (process.platform === "darwin") {
      // -g: 后台启动不抢前景焦点；-j: 隐藏应用窗口
      child = spawn("open", ["-g", "-j", "-a", desktop.appPath], {
        detached: true,
        stdio: "ignore",
      });
    } else if (process.platform === "win32") {
      child = spawn(desktop.appPath, [], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        shell: false,
      });
    } else {
      child = spawn(desktop.appPath, [], {
        detached: true,
        stdio: "ignore",
        shell: false,
      });
    }
    child.on("error", (err) => {
      launchError = err?.message || String(err);
    });
    child.unref();
  } catch (err) {
    return {
      ok: false,
      alreadyRunning: false,
      running: false,
      launched: false,
      localApiEnabled: false,
      appPath: desktop.appPath,
      waitedMs: 0,
      error: err?.message || String(err),
      actionRequired: "START_ZOTERO_MANUALLY",
      message: `尝试后台启动 Zotero 失败：${err?.message || String(err)}`,
    };
  }

  const startTime = Date.now();
  const maxWait = Math.max(3000, Number(timeoutMs) || 25000);
  const deadline = startTime + maxWait;
  let firstRunningAt = null;
  let lastProbe = initial;

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 600));
    if (launchError) {
      return {
        ok: false,
        alreadyRunning: false,
        running: false,
        launched: false,
        localApiEnabled: false,
        appPath: desktop.appPath,
        waitedMs: Date.now() - startTime,
        error: launchError,
        actionRequired: "START_ZOTERO_MANUALLY",
        message: `后台启动 Zotero 进程出错：${launchError}`,
      };
    }
    lastProbe = await probeZoteroLocalApi(1500);
    if (lastProbe.running && lastProbe.localApiEnabled) {
      return {
        ok: true,
        alreadyRunning: false,
        running: true,
        launched: true,
        localApiEnabled: true,
        appPath: desktop.appPath,
        waitedMs: Date.now() - startTime,
        message: "Zotero 已在后台自动启动，本地 API 已就绪。",
      };
    }
    if (lastProbe.running && !lastProbe.localApiEnabled) {
      if (!firstRunningAt) firstRunningAt = Date.now();
      // 刚启动时给 local API 留 3 秒初始化宽限期，超时且仍返回 403 则提示开启本地 API
      if (Date.now() - firstRunningAt >= 3000 && lastProbe.apiStatus === 403) {
        return {
          ok: false,
          alreadyRunning: false,
          running: true,
          launched: true,
          localApiEnabled: false,
          apiStatus: lastProbe.apiStatus,
          appPath: desktop.appPath,
          waitedMs: Date.now() - startTime,
          actionRequired: "ENABLE_ZOTERO_LOCAL_API",
          message: "Zotero 已在后台启动，但本地 API 返回 403。请手动打开 Zotero 设置 → 高级，勾选「允许此计算机上的其他应用程序与 Zotero 通讯」（可用于 http://localhost:23119/api/）。",
        };
      }
    }
  }

  return {
    ok: false,
    alreadyRunning: false,
    running: lastProbe.running,
    launched: true,
    localApiEnabled: lastProbe.localApiEnabled,
    apiStatus: lastProbe.apiStatus,
    appPath: desktop.appPath,
    waitedMs: Date.now() - startTime,
    actionRequired: lastProbe.running ? "ENABLE_ZOTERO_LOCAL_API" : "CHECK_ZOTERO_STARTUP",
    message: lastProbe.running
      ? "Zotero 已启动但本地 API 在超时前未就绪，请检查 Zotero 7 本地 API 开关。"
      : `已尝试在后台启动 Zotero（${desktop.appPath}），但 ${Math.round(maxWait / 1000)} 秒内未检测到本地端口 23119 就绪，请确认 Zotero 是否弹出配置框或手动启动。`,
  };
}

function quoteCmdToken(token) {
  const s = String(token);
  if (!/[\s"&|<>^()]/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

export function execEgoBrowser(binInfo, args, options = {}) {
  if (binInfo.needsShell && process.platform === "win32") {
    const comspec = process.env.ComSpec || "cmd.exe";
    const cmdLine = [quoteCmdToken(binInfo.binPath), ...args.map(quoteCmdToken)].join(" ");
    return spawnSync(comspec, ["/d", "/s", "/c", `"${cmdLine}"`], {
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024,
      windowsHide: true,
      windowsVerbatimArguments: true,
      shell: false,
      ...options,
    });
  }
  return spawnSync(binInfo.binPath, args, {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
    windowsHide: true,
    shell: false,
    ...options,
  });
}

export function runDoctor(label = "law-research-toolbox") {
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  const nodeOk = Number.isFinite(nodeMajor) && nodeMajor >= 18;
  const platform = process.platform;
  const binInfo = resolveEgoBrowserBin();
  const guide = getInstallGuidance(platform);
  const zoteroMcp = resolveZoteroMcpStatus();

  if (!binInfo.found) {
    return {
      ok: false,
      tool: label,
      platform,
      nodeVersion: process.versions.node,
      nodeOk,
      egoBrowser: { found: false, path: null, needsShell: false, version: null, runtimeOk: false },
      zoteroMcp,
      actionRequired: guide.actionRequired,
      installUrl: guide.url,
      guidance: guide.steps,
      message: "未找到 ego-browser 命令。请先安装 ego lite 并完成首次 Onboarding。",
    };
  }

  const verProc = execEgoBrowser(binInfo, ["--version"], { timeout: 10000 });
  const versionText = ((verProc.stdout || "") + " " + (verProc.stderr || "")).trim() || null;

  const probeScript =
    'console.log("__EGO_PROBE__" + JSON.stringify({ ready: true, text: "\\u6cd5\\u5b66\\u68c0\\u7d22" }));';
  const rtProc = execEgoBrowser(binInfo, ["nodejs"], { input: probeScript, timeout: 15000 });
  const combined = (rtProc.stdout || "") + "\n" + (rtProc.stderr || "");
  const mIdx = combined.lastIndexOf("__EGO_PROBE__");
  let runtimeOk = false;
  let unicodeRoundtripOk = false;
  let runtimeError = null;
  if (mIdx !== -1) {
    try {
      const parsed = JSON.parse(combined.slice(mIdx + "__EGO_PROBE__".length).split(/\r?\n/)[0].trim());
      runtimeOk = parsed?.ready === true;
      unicodeRoundtripOk = parsed?.text === "法学检索";
    } catch (e) {
      runtimeError = "探测 JSON 解析失败: " + e.message;
    }
  } else {
    runtimeError = (rtProc.stderr || rtProc.stdout || rtProc.error?.message || "ego-browser nodejs 探测无响应")
      .trim()
      .slice(0, 300);
  }

  const needsUpgrade = !runtimeOk && /unknown command|unrecognized/i.test(runtimeError || "");
  const allOk = nodeOk && runtimeOk && unicodeRoundtripOk;
  return {
    ok: allOk,
    tool: label,
    platform,
    nodeVersion: process.versions.node,
    nodeOk,
    egoBrowser: {
      found: true,
      path: binInfo.binPath,
      needsShell: binInfo.needsShell,
      fallbackLocalBin: !!binInfo.fallbackLocalBin,
      version: versionText,
      runtimeOk,
      unicodeRoundtripOk,
      runtimeError,
    },
    zoteroMcp,
    actionRequired: allOk
      ? undefined
      : !nodeOk
        ? "UPGRADE_NODEJS"
        : needsUpgrade
          ? "UPGRADE_EGO_LITE"
          : "CHECK_EGO_LITE_RUNNING",
    message: allOk
      ? `环境检查通过（Node.js ${process.versions.node} + ego-browser 就绪）`
      : needsUpgrade
        ? "当前 ego lite 版本过旧，请征得用户同意后运行 `ego-browser upgrade` 或前往 https://lite.ego.app/ 重新安装。"
        : "ego-browser 运行时探测未通过：" + (runtimeError || "请确认已打开 ego lite 并完成首次 Onboarding。"),
  };
}

/**
 * 在 ego-browser nodejs 进程中执行浏览器脚本，自动注入通用 helpers：
 * - PAYLOAD, MARKER, emitResult(obj)
 * - openSpace(spaceId, defaultName)
 * - waitForDomReady(page, timeoutMs)
 * - detectVisibleCaptcha(page)
 * - sanitizeFilenameForCrossPlatform(rawName, targetDir, fallbackExt)
 * - resolveUniqueSavePath(fsMod, pathMod, targetPath)
 */
export function runEgoScript(jsBody, payload, { extraHelpers = "" } = {}) {
  const binInfo = resolveEgoBrowserBin();
  if (!binInfo.found) {
    const guide = getInstallGuidance(process.platform);
    return {
      ok: false,
      platform: process.platform,
      actionRequired: guide.actionRequired,
      installUrl: guide.url,
      guidance: guide.steps,
      error: "未检测到 ego-browser 命令。请先安装 ego lite 并完成首次 Onboarding。",
    };
  }

  const wrappedRaw = String.raw`
const PAYLOAD = ${JSON.stringify(payload)};
const MARKER = ${JSON.stringify(RESULT_MARKER)};
let __activeTask = null;

function emitResult(obj) {
  const asciiJson = JSON.stringify(obj).replace(/[\u0080-\uffff]/g, (ch) =>
    "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0")
  );
  console.log(MARKER + asciiJson);
}

async function openSpace(spaceId, name) {
  const entry = spaceId === null || spaceId === undefined
    ? undefined
    : (await listTaskSpaces()).find((s) => s.id === Number(spaceId));
  let task;
  if (!entry) {
    task = await taskSpace(name || "法学检索任务");
  } else if (entry.ownership === "user") {
    task = await claimTaskSpace(Number(spaceId));
  } else if (entry.ownership === "agentDelegatedToUser") {
    task = await takeOverTaskSpace(Number(spaceId));
  } else {
    task = await taskSpace(Number(spaceId));
  }
  __activeTask = task;
  const managed = await task.pages();
  let page;
  if (managed.length > 0) {
    page = managed[0];
  } else {
    const tabs = await task.tabs();
    if (tabs.length > 0) {
      page = await task.adopt(tabs[0].page);
    } else {
      page = await task.newPage();
    }
  }
  return { task, page, createdNew: !entry };
}

async function waitForDomReady(page, timeoutMs = 15000) {
  const deadline = Date.now() + Math.max(2000, Number(timeoutMs) || 15000);
  while (Date.now() < deadline) {
    const ready = await page.evaluate(() => {
      return document.readyState !== "loading" && !!document.body;
    }).catch(() => false);
    if (ready) return true;
    await page.waitForTimeout(250);
  }
  return false;
}

function randomBetween(minMs, maxMs) {
  const lo = Math.max(0, Number(minMs) || 0);
  const hi = Math.max(lo, Number(maxMs) || lo);
  return lo + Math.floor(Math.random() * (hi - lo + 1));
}

async function humanWait(page, minMs = 800, maxMs = 1800) {
  await page.waitForTimeout(randomBetween(minMs, maxMs));
}

async function humanType(page, selector, text) {
  const value = String(text || "");
  await humanWait(page, 160, 380);
  await page.click(selector, { label: "focus input" }).catch(() => page.focus(selector).catch(() => {}));
  await humanWait(page, 120, 260);
  await page.fill(selector, "").catch(() => {});
  await humanWait(page, 90, 200);
  // 模拟真实人手节奏分段输入（ego-browser 原生 keyboard.insertText 完美支持中文）
  const step = value.length > 18 ? 3 : value.length > 8 ? 2 : 1;
  let typedOk = true;
  try {
    for (let i = 0; i < value.length; i += step) {
      const chunk = value.slice(i, i + step);
      await page.keyboard.insertText(chunk);
      await humanWait(page, 55, 145);
      if (i + step < value.length && Math.random() < 0.25) {
        await humanWait(page, 100, 240);
      }
    }
  } catch {
    typedOk = false;
  }
  const current = await page.evaluate((sel) => {
    const parts = String(sel).split(/>>\s*nth=/i);
    const css = parts[0].trim();
    const idx = parts.length > 1 ? Number(parts[1].trim()) || 0 : 0;
    const nodes = document.querySelectorAll(css);
    return nodes[idx]?.value ?? null;
  }, selector).catch(() => null);
  if (!typedOk || current !== value) {
    await page.fill(selector, value).catch(() => {});
  }
  await humanWait(page, 260, 560);
}

async function humanReadScroll(page, rounds = 1) {
  const count = Math.max(1, Math.min(3, Number(rounds) || 1));
  for (let i = 0; i < count; i++) {
    const dy = randomBetween(180, 480);
    await page.evaluate((deltaY) => {
      try {
        window.scrollBy({ top: deltaY, behavior: "smooth" });
      } catch {
        window.scrollBy(0, deltaY);
      }
    }, dy).catch(() => {});
    await humanWait(page, 480, 1050);
  }
}

async function detectVisibleCaptcha(page) {
  return await page.evaluate(() => {
    if (!document.body) return false;
    function isReallyVisibleOverlay(el) {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      if (r.width < 100 || r.height < 80) return false;
      if (r.top < -50 || r.top > window.innerHeight || r.left < -50 || r.left > window.innerWidth) return false;
      let cur = el;
      while (cur && cur !== document.body) {
        const st = getComputedStyle(cur);
        if (st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity) < 0.1) return false;
        cur = cur.parentElement;
      }
      return true;
    }
    const nodes = [
      ...document.querySelectorAll(
        'iframe[src*="captcha"], iframe[src*="turing.captcha"], #tcaptcha_transform_dy, .tcaptcha-transform, .verifybox, #verifybox, .nc-container, .captcha-modal'
      ),
    ];
    return nodes.some(isReallyVisibleOverlay);
  }).catch(() => false);
}

function sanitizeFilenameForCrossPlatform(rawName, targetDir, fallbackExt) {
  const baseOnly = String(rawName || "").replace(/^.*[\\/]/, "");
  const extMatch = baseOnly.match(/(\.[A-Za-z0-9]{1,8})$/);
  const cleanFallback = String(fallbackExt || "bin").replace(/^\.+/, "") || "bin";
  const ext = extMatch ? extMatch[1] : "." + cleanFallback;
  let stem = extMatch ? baseOnly.slice(0, -ext.length) : baseOnly;
  stem = stem.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\s+/g, " ").trim();
  stem = stem.replace(/[. ]+$/g, "");
  if (!stem) stem = "document";
  if (/^(CON|PRN|AUX|NUL|COM[0-9\u00b9\u00b2\u00b3]|LPT[0-9\u00b9\u00b2\u00b3])(\.|$)/i.test(stem)) {
    stem = "_" + stem;
  }
  const dirLen = (targetDir || "").length + 1;
  const maxTotalPath = 248;
  const maxStemLen = Math.max(8, Math.min(90, maxTotalPath - dirLen - ext.length));
  if (stem.length > maxStemLen) {
    const codeMatch = stem.match(/(\(FBM-[^)]+\))$/);
    const suffix = codeMatch ? codeMatch[1] : "";
    if (suffix && maxStemLen > suffix.length + 4) {
      const headLen = maxStemLen - suffix.length - 1;
      stem = stem.slice(0, headLen).replace(/[. ]+$/g, "") + "_" + suffix;
    } else {
      stem = stem.slice(0, maxStemLen).replace(/[. ]+$/g, "");
    }
  }
  if (!stem) stem = "doc";
  return stem + ext;
}

async function resolveUniqueSavePath(fsMod, pathMod, targetPath) {
  let candidate = targetPath;
  const dir = pathMod.dirname(targetPath);
  const ext = pathMod.extname(targetPath);
  const base = pathMod.basename(targetPath, ext);
  for (let n = 2; n < 1000; n++) {
    try {
      await fsMod.access(candidate);
      const suffix = "_" + n;
      const maxBase = Math.max(4, 248 - dir.length - 1 - ext.length - suffix.length);
      candidate = pathMod.join(dir, base.slice(0, maxBase).replace(/[. ]+$/g, "") + suffix + ext);
    } catch {
      return candidate;
    }
  }
  return candidate;
}

${extraHelpers}

try {
${jsBody}
} catch (err) {
  if (__activeTask && !PAYLOAD.keepSpace) {
    try { await __activeTask.finish({ keep: [] }); } catch {}
  }
  emitResult({
    ok: false,
    spaceId: __activeTask?.spaceId,
    spaceKept: !!(PAYLOAD.keepSpace && __activeTask),
    error: err?.message || String(err),
    stack: err?.stack,
  });
  process.exitCode = 1;
}
`;

  const wrapped = toAsciiEscaped(wrappedRaw);
  const proc = execEgoBrowser(binInfo, ["nodejs"], { input: wrapped });

  if (proc.error) {
    return {
      ok: false,
      exitCode: proc.status,
      error: `调用 ego-browser 失败 (${proc.error.code || proc.error.message})，路径: ${binInfo.binPath}`,
    };
  }

  const stdout = proc.stdout || "";
  const stderr = proc.stderr || "";
  const combined = stdout + "\n" + stderr;
  const markerIdx = combined.lastIndexOf(RESULT_MARKER);
  if (markerIdx !== -1) {
    const jsonLine = combined.slice(markerIdx + RESULT_MARKER.length).split(/\r?\n/)[0].trim();
    try {
      return JSON.parse(jsonLine);
    } catch (e) {
      return {
        ok: false,
        error: "解析结果 JSON 失败: " + e.message,
        rawStdout: stdout.slice(-2000),
        stderr: stderr.slice(-1000),
      };
    }
  }
  return {
    ok: false,
    exitCode: proc.status,
    error: stderr.trim() || stdout.trim() || "ego-browser 执行失败",
  };
}

export function closeTaskSpaceById(spaceId) {
  if (spaceId === null || spaceId === undefined) {
    throw new Error("close 命令需要传入 --space-id <N>");
  }
  return runEgoScript(
    String.raw`
      const entry = (await listTaskSpaces()).find(s => s.id === PAYLOAD.spaceId);
      if (!entry) {
        emitResult({ ok: true, closed: false, message: "TaskSpace 已不存在或已关闭", spaceId: PAYLOAD.spaceId });
      } else {
        const task = entry.ownership === "user"
          ? await claimTaskSpace(PAYLOAD.spaceId)
          : entry.ownership === "agentDelegatedToUser"
            ? await takeOverTaskSpace(PAYLOAD.spaceId)
            : await taskSpace(PAYLOAD.spaceId);
        await task.finish({ keep: [] });
        emitResult({ ok: true, closed: true, spaceId: PAYLOAD.spaceId });
      }
    `,
    { spaceId: Number(spaceId) },
  );
}

// ============================================================
// 跨进程单并发互斥锁 + 节流账本 & 风控冷却守卫（防高频限流）
// ============================================================

const RATE_GUARD_DIR = path.join(os.tmpdir(), "law-research-toolbox-guards");
const TEN_MINUTES_MS = 10 * 60 * 1000;

function getGuardPaths(site) {
  const safeSite = String(site || "default").replace(/[^a-z0-9_-]/gi, "_");
  return {
    lockPath: path.join(RATE_GUARD_DIR, `${safeSite}.lock`),
    statePath: path.join(RATE_GUARD_DIR, `${safeSite}.state.json`),
  };
}

function readGuardState(statePath) {
  try {
    if (!fs.existsSync(statePath)) return { history: [], lastFinishedAt: 0, cooldownUntil: 0, cooldownReason: null };
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
    const now = Date.now();
    const history = Array.isArray(parsed.history) ? parsed.history.filter((ts) => now - ts <= TEN_MINUTES_MS) : [];
    return {
      history,
      lastFinishedAt: Number(parsed.lastFinishedAt) || 0,
      cooldownUntil: Number(parsed.cooldownUntil) || 0,
      cooldownReason: parsed.cooldownReason || null,
    };
  } catch {
    return { history: [], lastFinishedAt: 0, cooldownUntil: 0, cooldownReason: null };
  }
}

function writeGuardState(statePath, state) {
  fs.mkdirSync(RATE_GUARD_DIR, { recursive: true });
  const tmpPath = `${statePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), "utf8");
  try {
    fs.renameSync(tmpPath, statePath);
  } catch {
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");
    try { fs.unlinkSync(tmpPath); } catch {}
  }
}

export function getRateGuardStatus(site = "pkulaw") {
  const { statePath, lockPath } = getGuardPaths(site);
  const state = readGuardState(statePath);
  const now = Date.now();
  const inCooldown = state.cooldownUntil > now;
  let locked = false;
  try {
    if (fs.existsSync(lockPath)) {
      const st = fs.statSync(lockPath);
      locked = now - st.mtimeMs < 240000;
    }
  } catch {
    locked = false;
  }
  return {
    site,
    locked,
    recentRequests10m: state.history.length,
    lastFinishedAt: state.lastFinishedAt || null,
    inCooldown,
    cooldownRemainingSec: inCooldown ? Math.ceil((state.cooldownUntil - now) / 1000) : 0,
    cooldownReason: inCooldown ? state.cooldownReason : null,
  };
}

export function clearSiteCooldown(site = "pkulaw") {
  const { statePath } = getGuardPaths(site);
  const state = readGuardState(statePath);
  state.cooldownUntil = 0;
  state.cooldownReason = null;
  writeGuardState(statePath, state);
  return { cleared: true, site };
}

export async function acquireSiteRateGuard(
  site = "pkulaw",
  {
    minGapMs = 3500,
    maxGapMs = 6500,
    burstThreshold = 10,
    burstMinGapMs = 6500,
    burstMaxGapMs = 10500,
    ignoreCooldown = false,
    noThrottle = false,
    lockTimeoutMs = 120000,
  } = {},
) {
  fs.mkdirSync(RATE_GUARD_DIR, { recursive: true });
  const { lockPath, statePath } = getGuardPaths(site);

  const preState = readGuardState(statePath);
  const nowPre = Date.now();
  if (!ignoreCooldown && preState.cooldownUntil > nowPre) {
    return {
      allowed: false,
      inCooldown: true,
      cooldownRemainingSec: Math.ceil((preState.cooldownUntil - nowPre) / 1000),
      cooldownReason: preState.cooldownReason || "此前触发频控/风控冷却",
      recentRequests10m: preState.history.length,
      waitedMs: 0,
      release() {},
    };
  }

  // 跨进程单并发互斥锁：杜绝多子智能体/多命令并发请求触发风控
  const lockStart = Date.now();
  let lockFd = null;
  while (lockFd === null) {
    try {
      lockFd = fs.openSync(lockPath, "wx");
      fs.writeFileSync(lockFd, JSON.stringify({ pid: process.pid, acquiredAt: Date.now() }), "utf8");
      fs.closeSync(lockFd);
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > 240000) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() - lockStart > lockTimeoutMs) {
        return {
          allowed: false,
          inCooldown: false,
          lockTimeout: true,
          cooldownReason: "等待前序同站点任务释放并发锁超时（避免并发触发限流）",
          waitedMs: Date.now() - lockStart,
          release() {},
        };
      }
      await new Promise((r) => setTimeout(r, 400 + Math.floor(Math.random() * 300)));
    }
  }

  const releaseLockFile = () => {
    try {
      if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
    } catch {
      // ignore
    }
  };

  // 获取锁后再复检一次冷却期（防止排队期间前序任务刚触发风控）
  const state = readGuardState(statePath);
  const nowLocked = Date.now();
  if (!ignoreCooldown && state.cooldownUntil > nowLocked) {
    releaseLockFile();
    return {
      allowed: false,
      inCooldown: true,
      cooldownRemainingSec: Math.ceil((state.cooldownUntil - nowLocked) / 1000),
      cooldownReason: state.cooldownReason || "前序任务触发风控冷却",
      recentRequests10m: state.history.length,
      waitedMs: Date.now() - lockStart,
      release() {},
    };
  }

  let throttleWaitedMs = 0;
  if (!noThrottle && state.lastFinishedAt > 0) {
    const isBurst = state.history.length >= burstThreshold;
    const lo = isBurst ? burstMinGapMs : minGapMs;
    const hi = isBurst ? burstMaxGapMs : maxGapMs;
    const targetGap = lo + Math.floor(Math.random() * Math.max(1, hi - lo + 1));
    const elapsed = Date.now() - state.lastFinishedAt;
    if (elapsed < targetGap) {
      const waitMs = targetGap - elapsed;
      throttleWaitedMs = waitMs;
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }

  let released = false;
  return {
    allowed: true,
    inCooldown: false,
    recentRequests10m: state.history.length,
    waitedMs: Date.now() - lockStart,
    throttleWaitedMs,
    release({ rateLimited = false, captchaRequired = false, cooldownSec = 0, reason = null } = {}) {
      if (released) return;
      released = true;
      try {
        const cur = readGuardState(statePath);
        const now = Date.now();
        cur.lastFinishedAt = now;
        cur.history = [...cur.history.filter((ts) => now - ts <= TEN_MINUTES_MS), now];
        if (rateLimited) {
          const sec = cooldownSec > 0 ? cooldownSec : 600;
          cur.cooldownUntil = Math.max(cur.cooldownUntil, now + sec * 1000);
          cur.cooldownReason = reason || "触发网站限流风控，建议冷却后重试或立即回退元典智库";
        } else if (captchaRequired) {
          const sec = cooldownSec > 0 ? cooldownSec : 180;
          cur.cooldownUntil = Math.max(cur.cooldownUntil, now + sec * 1000);
          cur.cooldownReason = reason || "触发人机验证，请手动通过或回退元典智库";
        }
        writeGuardState(statePath, cur);
      } finally {
        releaseLockFile();
      }
    },
  };
}

// ============================================================
// 纯 Node 侧跨平台安全文件名工具（供离线导出与回退存档复用）
// ============================================================

export function sanitizeFilenameNode(rawName, targetDir, fallbackExt = "txt") {
  const baseOnly = String(rawName || "").replace(/^.*[\\/]/, "");
  const extMatch = baseOnly.match(/(\.[A-Za-z0-9]{1,8})$/);
  const cleanFallback = String(fallbackExt || "txt").replace(/^\.+/, "") || "txt";
  const ext = extMatch ? extMatch[1] : "." + cleanFallback;
  let stem = extMatch ? baseOnly.slice(0, -ext.length) : baseOnly;
  stem = stem.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\s+/g, " ").trim().replace(/[. ]+$/g, "");
  if (!stem) stem = "document";
  if (/^(CON|PRN|AUX|NUL|COM[0-9\u00b9\u00b2\u00b3]|LPT[0-9\u00b9\u00b2\u00b3])(\.|$)/i.test(stem)) {
    stem = "_" + stem;
  }
  const dirLen = (targetDir || "").length + 1;
  const maxStemLen = Math.max(8, Math.min(90, 248 - dirLen - ext.length));
  if (stem.length > maxStemLen) {
    stem = stem.slice(0, maxStemLen).replace(/[. ]+$/g, "");
  }
  if (!stem) stem = "doc";
  return stem + ext;
}

export function resolveUniqueSavePathNode(targetPath) {
  let candidate = targetPath;
  const dir = path.dirname(targetPath);
  const ext = path.extname(targetPath);
  const base = path.basename(targetPath, ext);
  for (let n = 2; n < 1000; n++) {
    if (!fs.existsSync(candidate)) return candidate;
    const suffix = `_${n}`;
    const maxBase = Math.max(4, 248 - dir.length - 1 - ext.length - suffix.length);
    candidate = path.join(dir, base.slice(0, maxBase).replace(/[. ]+$/g, "") + suffix + ext);
  }
  return candidate;
}

// ============================================================
// 元典智库（open.chineselaw.com/mcp）零硬编码 Token 探测
// ============================================================

function isPlaceholderToken(tok) {
  if (!tok) return true;
  const s = String(tok).trim();
  if (s.length < 10) return true;
  return /^(YOUR_|<|REPLACE|sk_xxx|sk_your|example|placeholder|token)/i.test(s) || /<[^>]+>/.test(s);
}

function maskToken(tok) {
  const s = String(tok || "");
  if (s.length <= 10) return "***";
  return `${s.slice(0, 6)}***${s.slice(-4)}`;
}

function stripBearer(val) {
  return String(val || "").replace(/^Bearer\s+/i, "").trim();
}

export function resolveYuandianToken({ includeSecret = false } = {}) {
  const defaultUrl = process.env.YUANDIAN_MCP_URL?.trim() || "https://open.chineselaw.com/mcp";

  const envTok = stripBearer(process.env.YUANDIAN_API_TOKEN || process.env.YUANDIAN_TOKEN || "");
  if (!isPlaceholderToken(envTok)) {
    return {
      configured: true,
      source: process.env.YUANDIAN_API_TOKEN ? "env:YUANDIAN_API_TOKEN" : "env:YUANDIAN_TOKEN",
      url: defaultUrl,
      tokenMasked: maskToken(envTok),
      ...(includeSecret ? { token: envTok } : {}),
    };
  }

  const home = os.homedir();
  const mcpConfigCandidates = [
    path.join(home, ".gemini", "config", "mcp_config.json"),
    path.join(home, ".claude.json"),
    path.join(home, ".cursor", "mcp.json"),
    path.join(home, ".config", "claude", "claude_desktop_config.json"),
  ];
  if (process.platform === "win32" && process.env.APPDATA) {
    mcpConfigCandidates.push(path.join(process.env.APPDATA, "Claude", "claude_desktop_config.json"));
  }

  for (const cfgPath of mcpConfigCandidates) {
    try {
      if (!fs.existsSync(cfgPath)) continue;
      const cfg = JSON.parse(readTextFileSmart(cfgPath));
      const servers = cfg?.mcpServers || cfg?.servers || {};
      const entry =
        servers.yuandian ||
        Object.values(servers).find(
          (s) => typeof s?.url === "string" && /open\.chineselaw\.com\/mcp/i.test(s.url),
        );
      if (!entry) continue;
      const authHeader =
        entry?.headers?.Authorization ||
        entry?.headers?.authorization ||
        entry?.env?.YUANDIAN_API_TOKEN ||
        "";
      const tok = stripBearer(authHeader);
      if (!isPlaceholderToken(tok)) {
        return {
          configured: true,
          source: `mcp_config:${path.basename(cfgPath)}`,
          url: entry.url || defaultUrl,
          tokenMasked: maskToken(tok),
          ...(includeSecret ? { token: tok } : {}),
        };
      }
    } catch {
      // ignore malformed config files
    }
  }

  return {
    configured: false,
    source: null,
    url: defaultUrl,
    tokenMasked: null,
    ...(includeSecret ? { token: null } : {}),
  };
}
