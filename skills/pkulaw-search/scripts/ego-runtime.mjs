/**
 * 跨平台 ego-browser 共享运行时底座，零 npm 依赖，要求 Node.js >= 18。
 *
 * 核心能力：
 * - Windows .exe / .cmd / .bat 安全异步调用与子进程树清理
 * - 纯 ASCII 往返通道，免疫 Windows 控制台编码乱码
 * - 跨进程可续期租约锁、串行僵锁回收与限流/验证码双冷却账本
 * - TaskSpace 按站点归属登记与统一收尾权限保护
 * - 目标目录临时文件、原子排他提交与分格式下载验真
 * - Zotero 本地读取态探测、后台静默启动与读写状态分离
 * - 元典智库零硬编码 Token 发现与 HTTPS 端点白名单校验
 */

import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const RESULT_MARKER = "__EGO_TOOLBOX_RESULT_JSON__";

export function toAsciiEscaped(str) {
  return String(str).replace(/[\u0080-\uffff]/g, (ch) => {
    return "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0");
  });
}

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
  const { targets } = loadTargetsFromOpts(urls, urlsFile, { allowPartial: true });
  return targets.map((t) => t.url);
}

export function loadTargetsFromOpts(urls = [], urlsFile = null, { allowPartial = false } = {}) {
  const map = new Map();
  let skippedCount = 0;
  let upstreamStatus = {
    hasFile: Boolean(urlsFile),
    upstreamOk: true,
    upstreamIncomplete: false,
    reasons: [],
  };

  for (const u of urls || []) {
    const s = String(u || "").trim();
    if (s.startsWith("http")) {
      if (!map.has(s)) map.set(s, { url: s, meta: null });
    } else if (s) {
      skippedCount += 1;
    }
  }

  if (urlsFile) {
    const raw = readTextFileSmart(urlsFile).trim();
    if (raw.startsWith("[") || raw.startsWith("{")) {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed) && parsed && typeof parsed === "object") {
        if (parsed.ok === false) {
          upstreamStatus.upstreamOk = false;
          upstreamStatus.upstreamIncomplete = true;
          upstreamStatus.reasons.push("upstream_ok_false");
        }
        if (parsed.incomplete || parsed.upstreamIncomplete) {
          upstreamStatus.upstreamIncomplete = true;
          upstreamStatus.reasons.push("upstream_incomplete");
        }
        if (parsed.stoppedForAuth) {
          upstreamStatus.upstreamIncomplete = true;
          upstreamStatus.reasons.push("upstream_stopped_for_auth");
        }
        if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
          upstreamStatus.upstreamIncomplete = true;
          upstreamStatus.reasons.push(`upstream_errors_${parsed.errors.length}`);
        }
        if (Array.isArray(parsed.failedFilters) && parsed.failedFilters.length > 0) {
          upstreamStatus.upstreamIncomplete = true;
          upstreamStatus.reasons.push("upstream_failed_filters");
        }
      }
      const arr = Array.isArray(parsed) ? parsed : parsed.rows || parsed.items || parsed.urls || [];
      for (const item of arr) {
        if (typeof item === "string") {
          const s = item.trim();
          if (s.startsWith("http")) {
            if (!map.has(s)) map.set(s, { url: s, meta: null });
          } else if (s) {
            skippedCount += 1;
          }
          continue;
        }
        const href = item?.href || item?.url || "";
        if (typeof href === "string" && href.startsWith("http")) {
          const existing = map.get(href);
          if (!existing) {
            map.set(href, { url: href, meta: item });
          } else if (!existing.meta) {
            existing.meta = item;
          } else {
            existing.meta = { ...item, ...existing.meta };
          }
        } else {
          skippedCount += 1;
        }
      }
    } else {
      for (const line of raw.split(/\r?\n/)) {
        const s = line.trim();
        if (!s) continue;
        if (s.startsWith("http")) {
          if (!map.has(s)) map.set(s, { url: s, meta: null });
        } else {
          skippedCount += 1;
        }
      }
    }
  }

  if (skippedCount > 0) {
    upstreamStatus.upstreamIncomplete = true;
    upstreamStatus.reasons.push(`skipped_missing_url_${skippedCount}`);
  }

  const blocked = !allowPartial && upstreamStatus.upstreamIncomplete;
  return {
    targets: [...map.values()],
    skippedCount,
    upstreamStatus,
    blocked,
  };
}

export function getInstallGuidance(platform = process.platform) {
  if (platform === "win32") {
    return {
      actionRequired: "INSTALL_EGO_LITE",
      url: "https://lite.ego.app/",
      steps: [
        "1. 访问 https://lite.ego.app/ 下载并运行 Windows 安装包；遇 SmartScreen 提示时选择“更多信息”再点“仍要运行”。",
        "2. 打开 ego lite 并完成首次 Onboarding，将 ego-browser 注册到系统 PATH。",
        "3. 重开终端或 IDE 刷新 PATH，在 PowerShell 运行 `Get-Command ego-browser` 或在 cmd 运行 `where ego-browser` 确认就绪。",
      ],
    };
  }
  if (platform === "darwin") {
    return {
      actionRequired: "INSTALL_EGO_LITE",
      url: "https://lite.ego.app/",
      steps: [
        "1. 访问 https://lite.ego.app/ 下载并安装 macOS 版 ego lite。",
        "2. 打开 ego lite 并完成首次 Onboarding，将 ego-browser 注册到 ~/.local/bin。",
        "3. 如终端提示找不到命令，请将 `~/.local/bin` 加入 PATH 后重试。",
      ],
    };
  }
  return {
    actionRequired: "UNSUPPORTED_PLATFORM",
    url: "https://lite.ego.app/",
    steps: [
      `当前平台 (${platform}) 暂无 ego lite 官方安装包，请访问 https://lite.ego.app/ 查看最新支持情况。`,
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

function inspectZoteroMcpPackage(binPath) {
  if (!binPath) return { packageHint: null, verifiedWritePackage: false };
  try {
    const real = fs.realpathSync(binPath);
    if (/zotero-mcp-server/i.test(real)) {
      return { packageHint: "zotero-mcp-server", verifiedWritePackage: true };
    }
    const head = fs.readFileSync(real, "utf8").slice(0, 600);
    if (/zotero-mcp-server/i.test(head)) {
      return { packageHint: "zotero-mcp-server", verifiedWritePackage: true };
    }
    if (/zotero_mcp/i.test(head)) {
      return { packageHint: "zotero_mcp_unknown_dist", verifiedWritePackage: false };
    }
  } catch {
    // ignore
  }
  return { packageHint: null, verifiedWritePackage: false };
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
  const pkgInfo = inspectZoteroMcpPackage(zoteroBin.binPath);
  return {
    optional: true,
    requiredPackage: "zotero-mcp-server",
    cliCommand: "zotero-mcp",
    zoteroMcpFound: zoteroBin.found,
    zoteroMcpPath: zoteroBin.binPath,
    packageHint: pkgInfo.packageHint,
    verifiedWritePackage: pkgInfo.verifiedWritePackage,
    writeCapabilityVerified: false,
    writeCheckRequired: true,
    uvxFound: uvxBin.found,
    zoteroDesktopInstalled: desktop.found,
    zoteroDesktopPath: desktop.appPath,
    recommendation: zoteroBin.found
      ? "已检测到 zotero-mcp 命令。请确认安装来源为 PyPI 包 `zotero-mcp-server` 而非只读包 `zotero-mcp`；本地只读需 Zotero 7+ 并开启本地 API，本地写入需 Zotero 10+ 且在调用写工具前先运行 `ensure-zotero`，再调用 `zotero_write_capabilities` 核验本地写入模式。"
      : "未检测到 zotero-mcp。未安装时可使用离线 .ris/.bib 或法律 CSL JSON 导出；如需写入本地 Zotero，请安装 Zotero 10+，在设置 -> 高级中勾选「允许此计算机上的其他应用程序与 Zotero 通讯」，运行 `uv tool install zotero-mcp-server` 并配置本地 Zotero MCP。",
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
      return {
        running: false,
        localApiEnabled: false,
        readReady: false,
        writeReady: null,
        writeCheckRequired: true,
        pingStatus,
        apiStatus,
      };
    }
  } catch {
    return {
      running: false,
      localApiEnabled: false,
      readReady: false,
      writeReady: null,
      writeCheckRequired: true,
      pingStatus,
      apiStatus,
    };
  }
  try {
    const apiRes = await fetch(`${base}/api/users/0/collections?limit=1`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    apiStatus = apiRes.status;
    const readReady = apiRes.status === 200;
    return {
      running: true,
      localApiEnabled: readReady,
      readReady,
      writeReady: null,
      writeCheckRequired: true,
      pingStatus,
      apiStatus,
    };
  } catch {
    return {
      running: true,
      localApiEnabled: false,
      readReady: false,
      writeReady: null,
      writeCheckRequired: true,
      pingStatus,
      apiStatus,
    };
  }
}

export async function ensureZoteroRunning({ timeoutMs = 25000, autoStart = true } = {}) {
  const desktop = resolveZoteroDesktopApp();
  const initial = await probeZoteroLocalApi(1800);
  if (initial.running && initial.readReady) {
    return {
      ok: true,
      alreadyRunning: true,
      running: true,
      launched: false,
      localApiEnabled: true,
      readReady: true,
      writeReady: null,
      writeCheckRequired: true,
      nextStep: "CALL_ZOTERO_WRITE_CAPABILITIES",
      appPath: desktop.appPath,
      waitedMs: 0,
      message: "Zotero 本地读取接口已就绪。仅读取文献或批注时可直接调用只读工具；执行写入前必须先调用 zotero_write_capabilities 核验本地写入模式与授权状态。",
    };
  }
  if (initial.running && !initial.readReady) {
    return {
      ok: false,
      alreadyRunning: true,
      running: true,
      launched: false,
      localApiEnabled: false,
      readReady: false,
      writeReady: false,
      writeCheckRequired: true,
      apiStatus: initial.apiStatus,
      appPath: desktop.appPath,
      waitedMs: 0,
      actionRequired: "ENABLE_ZOTERO_LOCAL_API",
      message: `Zotero 已在运行，但本地 API 不可访问（HTTP ${initial.apiStatus ?? "ERR"}）。请打开 Zotero 设置 -> 高级，勾选「允许此计算机上的其他应用程序与 Zotero 通讯」。`,
    };
  }
  if (!autoStart) {
    return {
      ok: false,
      alreadyRunning: false,
      running: false,
      launched: false,
      localApiEnabled: false,
      readReady: false,
      writeReady: false,
      writeCheckRequired: true,
      appPath: desktop.appPath,
      waitedMs: 0,
      actionRequired: desktop.found ? "START_ZOTERO" : "INSTALL_ZOTERO",
      message: desktop.found
        ? "Zotero 当前未运行，因指定 --no-start 未自动启动。"
        : "未检测到本机安装 Zotero。只读需 Zotero 7+，本地写入需安装 Zotero 10+。",
    };
  }
  if (!desktop.found) {
    return {
      ok: false,
      alreadyRunning: false,
      running: false,
      launched: false,
      localApiEnabled: false,
      readReady: false,
      writeReady: false,
      writeCheckRequired: true,
      appPath: null,
      waitedMs: 0,
      actionRequired: "INSTALL_ZOTERO",
      downloadUrl: "https://www.zotero.org/",
      message: "未检测到本机安装 Zotero，可通过环境变量 ZOTERO_APP_PATH 指定路径；只读需 Zotero 7+，本地写入需 Zotero 10+。",
    };
  }

  let launchError = null;
  try {
    let child;
    if (process.platform === "darwin") {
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
      readReady: false,
      writeReady: false,
      writeCheckRequired: true,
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
        readReady: false,
        writeReady: false,
        writeCheckRequired: true,
        appPath: desktop.appPath,
        waitedMs: Date.now() - startTime,
        error: launchError,
        actionRequired: "START_ZOTERO_MANUALLY",
        message: `后台启动 Zotero 进程出错：${launchError}`,
      };
    }
    lastProbe = await probeZoteroLocalApi(1500);
    if (lastProbe.running && lastProbe.readReady) {
      return {
        ok: true,
        alreadyRunning: false,
        running: true,
        launched: true,
        localApiEnabled: true,
        readReady: true,
        writeReady: null,
        writeCheckRequired: true,
        nextStep: "CALL_ZOTERO_WRITE_CAPABILITIES",
        negativeCacheHint: "若启动 Zotero 前已调用过 zotero_write_capabilities 且返回失败，zotero-mcp-server 会缓存失败结果 60 秒；请等待满 60 秒或重连 MCP 后再复查。",
        appPath: desktop.appPath,
        waitedMs: Date.now() - startTime,
        message: "Zotero 已在后台启动且本地读取接口就绪。执行写入前请调用 zotero_write_capabilities 确认本地写入模式。",
      };
    }
    if (lastProbe.running && !lastProbe.readReady) {
      if (!firstRunningAt) firstRunningAt = Date.now();
      if (Date.now() - firstRunningAt >= 3000 && lastProbe.apiStatus === 403) {
        return {
          ok: false,
          alreadyRunning: false,
          running: true,
          launched: true,
          localApiEnabled: false,
          readReady: false,
          writeReady: false,
          writeCheckRequired: true,
          apiStatus: lastProbe.apiStatus,
          appPath: desktop.appPath,
          waitedMs: Date.now() - startTime,
          actionRequired: "ENABLE_ZOTERO_LOCAL_API",
          message: "Zotero 已在后台启动，但本地 API 返回 403。请打开 Zotero 设置 -> 高级，勾选「允许此计算机上的其他应用程序与 Zotero 通讯」。",
        };
      }
    }
  }

  return {
    ok: false,
    alreadyRunning: false,
    running: lastProbe.running,
    launched: true,
    localApiEnabled: lastProbe.readReady,
    readReady: lastProbe.readReady,
    writeReady: false,
    writeCheckRequired: true,
    apiStatus: lastProbe.apiStatus,
    appPath: desktop.appPath,
    waitedMs: Date.now() - startTime,
    actionRequired: lastProbe.running ? "ENABLE_ZOTERO_LOCAL_API" : "CHECK_ZOTERO_STARTUP",
    message: lastProbe.running
      ? "Zotero 已启动但本地 API 在超时前未就绪，请检查设置中的本地 API 开关。"
      : `已尝试后台启动 Zotero（${desktop.appPath}），但 ${Math.round(maxWait / 1000)} 秒内未检测到本地端口 23119 就绪，请确认是否有弹窗或手动启动。`,
  };
}

function quoteCmdToken(token) {
  const s = String(token);
  if (!/[\s"&|<>^()]/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

const activeChildProcesses = new Set();

function terminateChildTree(child) {
  if (!child || !child.pid) return;
  const pid = child.pid;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(pid), "/t", "/f"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } else {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        try {
          child.kill("SIGTERM");
        } catch {
          // ignore
        }
      }
      setTimeout(() => {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
      }, 600).unref();
    }
  } catch {
    // ignore
  }
}

export function terminateAllActiveChildren() {
  for (const child of [...activeChildProcesses]) {
    terminateChildTree(child);
  }
}

export async function terminateAllActiveChildrenAndWait(maxWaitMs = 1500) {
  const children = [...activeChildProcesses];
  if (children.length === 0) return;
  const waiters = children.map(
    (child) =>
      new Promise((resolve) => {
        if (!child || child.exitCode !== null || child.signalCode !== null) {
          resolve();
          return;
        }
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        child.once("exit", done);
        child.once("close", done);
        terminateChildTree(child);
        setTimeout(() => {
          if (!settled && child.pid) {
            try {
              if (process.platform === "win32") {
                spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore", windowsHide: true });
              } else {
                try {
                  process.kill(-child.pid, "SIGKILL");
                } catch {
                  child.kill("SIGKILL");
                }
              }
            } catch {
              // ignore
            }
          }
          setTimeout(done, 150);
        }, Math.max(300, maxWaitMs - 200));
      }),
  );
  await Promise.all(waiters);
}

export function execEgoBrowser(binInfo, args, options = {}) {
  const timeoutMs = Number(options.timeout) || 0;
  const maxBuffer = Number(options.maxBuffer) || 20 * 1024 * 1024;
  const input = options.input;
  const onSpawn = typeof options.onSpawn === "function" ? options.onSpawn : null;

  return new Promise((resolve) => {
    let child;
    const isWinCmd = binInfo.needsShell && process.platform === "win32";
    const spawnOpts = {
      windowsHide: true,
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
    };

    try {
      if (isWinCmd) {
        const comspec = process.env.ComSpec || "cmd.exe";
        const cmdLine = [quoteCmdToken(binInfo.binPath), ...args.map(quoteCmdToken)].join(" ");
        child = spawn(comspec, ["/d", "/s", "/c", `"${cmdLine}"`], {
          ...spawnOpts,
          windowsVerbatimArguments: true,
        });
      } else {
        child = spawn(binInfo.binPath, args, spawnOpts);
      }
    } catch (error) {
      resolve({ status: null, stdout: "", stderr: "", error });
      return;
    }

    activeChildProcesses.add(child);
    if (onSpawn && child.pid) {
      try {
        onSpawn(child.pid);
      } catch {
        // ignore
      }
    }

    const stdoutChunks = [];
    const stderrChunks = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let overflowError = null;
    let timedOut = false;
    let settled = false;
    let timer = null;

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      activeChildProcesses.delete(child);
      if (onSpawn) {
        try {
          onSpawn(null);
        } catch {
          // ignore
        }
      }
      resolve(payload);
    };

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        terminateChildTree(child);
      }, timeoutMs);
      timer.unref();
    }

    child.stdout?.on("data", (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stdoutBytes += buf.length;
      if (stdoutBytes > maxBuffer) {
        overflowError = new Error(`ego-browser stdout 超过缓冲上限 (${maxBuffer} 字节)`);
        terminateChildTree(child);
        return;
      }
      stdoutChunks.push(buf);
    });

    child.stderr?.on("data", (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      stderrBytes += buf.length;
      if (stderrBytes > maxBuffer) {
        overflowError = new Error(`ego-browser stderr 超过缓冲上限 (${maxBuffer} 字节)`);
        terminateChildTree(child);
        return;
      }
      stderrChunks.push(buf);
    });

    child.on("error", (error) => {
      finish({
        status: null,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        error,
      });
    });

    child.on("close", (code, signal) => {
      const error = overflowError || (timedOut ? Object.assign(new Error(`ego-browser 执行超时 (${timeoutMs}ms)`), { code: "ETIMEDOUT" }) : null);
      finish({
        status: code,
        signal,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        error,
      });
    });

    if (child.stdin) {
      child.stdin.on("error", () => {});
      if (input !== undefined && input !== null) {
        child.stdin.end(String(input), "utf8");
      } else {
        child.stdin.end();
      }
    }
  });
}

export async function runDoctor(label = "law-research-toolbox") {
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

  const verProc = await execEgoBrowser(binInfo, ["--version"], { timeout: 10000 });
  const versionText = ((verProc.stdout || "") + " " + (verProc.stderr || "")).trim() || null;

  const probeScript =
    'console.log("__EGO_PROBE__" + JSON.stringify({ ready: true, text: "\\u6cd5\\u5b66\\u68c0\\u7d22" }));';
  const rtProc = await execEgoBrowser(binInfo, ["nodejs"], { input: probeScript, timeout: 15000 });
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

// ============================================================
// TaskSpace 按站点归属登记表
// ============================================================

const RATE_GUARD_DIR = path.join(os.tmpdir(), "law-research-toolbox-guards");
const TEN_MINUTES_MS = 10 * 60 * 1000;
const LOCK_HEARTBEAT_INTERVAL_MS = 25 * 1000;
const LOCK_STALE_HEARTBEAT_MS = 300 * 1000;

function safeSiteKey(site) {
  return String(site || "default").replace(/[^a-z0-9_-]/gi, "_");
}

function withShortFileLockSync(lockPath, fn, maxWaitMs = 4000) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const start = Date.now();
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  let acquired = false;
  while (!acquired) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      fs.writeFileSync(fd, token, "utf8");
      fs.closeSync(fd);
      acquired = true;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > 15000) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() - start > maxWaitMs) {
        throw new Error(`等待内部状态锁超时: ${path.basename(lockPath)}`);
      }
      const pauseUntil = Date.now() + 30;
      while (Date.now() < pauseUntil) {
        // brief spin for short metadata lock
      }
    }
  }
  try {
    return fn();
  } finally {
    try {
      if (fs.existsSync(lockPath) && fs.readFileSync(lockPath, "utf8") === token) {
        fs.unlinkSync(lockPath);
      }
    } catch {
      // ignore
    }
  }
}

function getOwnedSpacesPath(site) {
  const key = safeSiteKey(site);
  return {
    filePath: path.join(RATE_GUARD_DIR, `owned-spaces-${key}.json`),
    lockPath: path.join(RATE_GUARD_DIR, `owned-spaces-${key}.lock`),
  };
}

export function listOwnedSpaces(site = "default") {
  const { filePath } = getOwnedSpacesPath(site);
  try {
    if (!fs.existsSync(filePath)) return [];
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return Object.keys(parsed || {})
      .map((k) => Number(k))
      .filter((n) => Number.isFinite(n));
  } catch {
    return [];
  }
}

export function registerOwnedSpace(site = "default", spaceId) {
  const sid = Number(spaceId);
  if (!Number.isFinite(sid)) return;
  const { filePath, lockPath } = getOwnedSpacesPath(site);
  withShortFileLockSync(lockPath, () => {
    let data = {};
    try {
      if (fs.existsSync(filePath)) data = JSON.parse(fs.readFileSync(filePath, "utf8")) || {};
    } catch {
      data = {};
    }
    data[String(sid)] = { spaceId: sid, site: safeSiteKey(site), pid: process.pid, registeredAt: Date.now() };
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    try {
      fs.renameSync(tmp, filePath);
    } catch {
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
      try { fs.unlinkSync(tmp); } catch {}
    }
  });
}

export function unregisterOwnedSpace(site = "default", spaceId) {
  const sid = Number(spaceId);
  if (!Number.isFinite(sid)) return;
  const { filePath, lockPath } = getOwnedSpacesPath(site);
  withShortFileLockSync(lockPath, () => {
    let data = {};
    try {
      if (fs.existsSync(filePath)) data = JSON.parse(fs.readFileSync(filePath, "utf8")) || {};
    } catch {
      data = {};
    }
    if (!(String(sid) in data)) return;
    delete data[String(sid)];
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
    try {
      fs.renameSync(tmp, filePath);
    } catch {
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf8");
      try { fs.unlinkSync(tmp); } catch {}
    }
  });
}

// ============================================================
// 分格式下载验真与原子提交，Node 与浏览器侧共用一套实现
// ============================================================

const DOWNLOAD_VERIFY_HELPER_SRC = String.raw`
function decodeTextBufferSmart(buf) {
  if (!buf || buf.length === 0) return "";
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
  return buf.toString("utf8");
}

function detectInterceptText(text) {
  const sample = String(text || "");
  if (!sample.trim()) return "文件内容为空";
  const trimmed = sample.trim();
  const lower = sample.toLowerCase();
  if (/^\s*\{[\s\S]*\}\s*$/.test(trimmed) && trimmed.length < 32768) {
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        const errKeys = ["error", "errcode", "errorCode", "code", "status", "msg", "message", "success"];
        if (errKeys.some((k) => k in obj)) {
          return "返回为 JSON 接口响应而非正文文档";
        }
      }
    } catch {
      // ignore non-json
    }
  }
  const isHtmlDoc = /<!doctype\s+html|<html[\s>]/i.test(sample.slice(0, 4096));
  const loginOrGateRe = /(用户登录|机构登录|请先登录|请登录后|账号登录|扫码登录|登录过期|登录已失效|未登录|安全验证|人机验证|滑动拼图|无下载权限|暂无下载权限|购买全文|订购该库|访问过于频繁|操作过于频繁|请求过于频繁|今日.{0,8}(上限|次数)|系统错误|服务器错误|系统异常|页面不存在|服务暂不可用|401\s+unauthorized|403\s+forbidden|404\s+not\s+found|500\s+internal\s+server\s+error|502\s+bad\s+gateway|503\s+service\s+unavailable|429\s+too\s+many\s+requests|too\s+many\s+requests)/i;
  const match = sample.match(loginOrGateRe);
  if (match) {
    if (isHtmlDoc || sample.length < 4000) {
      return "疑似登录/权限/错误拦截响应：" + match[0];
    }
    if (/<title[^>]*>[^<]*(登录|验证|错误|异常|401|403|404|429|500|502|503|受限|提示)[^<]*<\/title>/i.test(sample.slice(0, 8192))) {
      return "页面标题显示为登录/错误拦截页";
    }
  }
  if (isHtmlDoc && /<form[^>]*(login|passport|verify|captcha)/i.test(lower)) {
    return "包含登录或验证表单";
  }
  return null;
}

async function verifyDownloadedFile(fsMod, filePath, format) {
  const fmt = String(format || "").toLowerCase();
  const st = await fsMod.stat(filePath);
  if (!st.isFile() || st.size <= 0) {
    return { ok: false, formatVerified: false, contentVerified: false, sizeBytes: st.size, detectedType: "empty", error: "下载文件为空（0 字节）" };
  }
  const buf = await fsMod.readFile(filePath);
  const headAscii = buf.subarray(0, Math.min(buf.length, 32)).toString("ascii");
  const isPdf = buf.length >= 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-";
  const isOle2 = buf.length >= 8 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0;
  const isZip = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07);
  const isRtf = /^\s*\{\\rtf/i.test(headAscii);

  if (fmt === "pdf") {
    if (!isPdf || st.size < 100) {
      const txt = decodeTextBufferSmart(buf.subarray(0, Math.min(buf.length, 8192)));
      const why = detectInterceptText(txt) || "文件头非 %PDF- 或文件过小";
      return { ok: false, formatVerified: false, contentVerified: false, sizeBytes: st.size, detectedType: "invalid_pdf", error: "PDF 验真失败：" + why };
    }
    return { ok: true, formatVerified: true, contentVerified: false, sizeBytes: st.size, detectedType: "pdf" };
  }

  if (fmt === "caj") {
    const headText = decodeTextBufferSmart(buf.subarray(0, Math.min(buf.length, 8192))).trimStart();
    if (/^(<!doctype\s+html|<html[\s>]|<\?xml|\{\s*"(code|status|error|msg|message)")/i.test(headText)) {
      const why = detectInterceptText(headText) || "返回为 HTML/JSON 文本而非 CAJ 文档";
      return { ok: false, formatVerified: false, contentVerified: false, sizeBytes: st.size, detectedType: "html_or_json", error: "CAJ 验真失败：" + why };
    }
    const isCajMagic = /^(CAJ|HN|KDH|PDF|%PDF-)/i.test(headAscii) || isZip || isOle2 || buf.subarray(0, 64).some((b) => b === 0);
    if (!isCajMagic || st.size < 128) {
      const why = detectInterceptText(headText) || "不符合 CAJ 二进制文档特征";
      return { ok: false, formatVerified: false, contentVerified: false, sizeBytes: st.size, detectedType: "unknown_caj", error: "CAJ 验真失败：" + why };
    }
    return { ok: true, formatVerified: true, contentVerified: false, sizeBytes: st.size, detectedType: "caj" };
  }

  if (fmt === "word" || fmt === "wps" || fmt === "pure") {
    if (isZip) {
      const rawLatin = buf.toString("latin1");
      const hasOfficeEntry = rawLatin.includes("[Content_Types].xml") || rawLatin.includes("word/document.xml");
      if (!hasOfficeEntry) {
        return { ok: false, formatVerified: false, contentVerified: false, sizeBytes: st.size, detectedType: "generic_zip", error: "ZIP 容器缺少 Word 文档结构标记" };
      }
      return { ok: true, formatVerified: true, contentVerified: false, sizeBytes: st.size, detectedType: "docx" };
    }
    if (isOle2) {
      return { ok: true, formatVerified: true, contentVerified: false, sizeBytes: st.size, detectedType: "ole2_doc" };
    }
    if (isRtf) {
      return { ok: true, formatVerified: true, contentVerified: true, sizeBytes: st.size, detectedType: "rtf" };
    }
    const fullText = decodeTextBufferSmart(buf);
    const intercept = detectInterceptText(fullText);
    if (intercept) {
      return { ok: false, formatVerified: false, contentVerified: false, sizeBytes: st.size, detectedType: "intercept_page", error: "文档验真失败：" + intercept };
    }
    const isWordMhtml = /MIME-Version:|Content-Type:\s*multipart\/related|<w:WordDocument|xmlns:w=["']urn:schemas-microsoft-com:office:word["']|mso-style-name/i.test(fullText.slice(0, 8192));
    if (isWordMhtml) {
      return { ok: true, formatVerified: true, contentVerified: true, sizeBytes: st.size, detectedType: "word_mhtml_doc" };
    }
    if (/<!doctype\s+html|<html[\s>]/i.test(fullText.slice(0, 4096))) {
      return { ok: false, formatVerified: false, contentVerified: false, sizeBytes: st.size, detectedType: "plain_html_not_word", error: "文档验真失败：返回为普通 HTML 网页而非 Word 文档" };
    }
    if (fmt === "pure" && fullText.trim().length > 0) {
      return { ok: true, formatVerified: true, contentVerified: true, sizeBytes: st.size, detectedType: "pure_text" };
    }
    return { ok: false, formatVerified: false, contentVerified: false, manualCheckRequired: true, sizeBytes: st.size, detectedType: "unrecognized_text_doc", error: "文档验真失败：无法确认文件属于有效 Word 或 WPS 文档" };
  }

  if (fmt === "txt") {
    const fullText = decodeTextBufferSmart(buf);
    if (/^\s*(<!doctype\s+html|<html[\s>])/i.test(fullText)) {
      return { ok: false, formatVerified: false, contentVerified: false, sizeBytes: st.size, detectedType: "html_in_txt", error: "TXT 验真失败：返回内容为 HTML 网页" };
    }
    const intercept = detectInterceptText(fullText);
    if (intercept) {
      return { ok: false, formatVerified: false, contentVerified: false, sizeBytes: st.size, detectedType: "intercept_txt", error: "TXT 验真失败：" + intercept };
    }
    return { ok: true, formatVerified: true, contentVerified: true, sizeBytes: st.size, detectedType: "txt" };
  }

  if (fmt === "html") {
    const fullText = decodeTextBufferSmart(buf);
    const intercept = detectInterceptText(fullText);
    if (intercept) {
      return { ok: false, formatVerified: false, contentVerified: false, sizeBytes: st.size, detectedType: "intercept_html", error: "HTML 验真失败：" + intercept };
    }
    return { ok: true, formatVerified: true, contentVerified: true, sizeBytes: st.size, detectedType: "html" };
  }

  return { ok: false, formatVerified: false, contentVerified: false, sizeBytes: st.size, detectedType: "unsupported", error: "不支持验真的文件格式: " + fmt };
}

async function commitTempFileAtomically(fsMod, pathMod, tempPath, targetPath, { overwrite = false, allowAutoRename = false } = {}) {
  const dir = pathMod.dirname(targetPath);
  const ext = pathMod.extname(targetPath);
  const base = pathMod.basename(targetPath, ext);
  await fsMod.mkdir(dir, { recursive: true });

  if (overwrite && !allowAutoRename) {
    await fsMod.rename(tempPath, targetPath);
    return { ok: true, savedPath: targetPath };
  }

  const maxTries = allowAutoRename ? 999 : 1;
  for (let attempt = 0; attempt < maxTries; attempt++) {
    let candidate = targetPath;
    if (attempt > 0) {
      const suffix = "_" + (attempt + 1);
      const maxBase = Math.max(4, 248 - dir.length - 1 - ext.length - suffix.length);
      candidate = pathMod.join(dir, base.slice(0, maxBase).replace(/[. ]+$/g, "") + suffix + ext);
    }
    try {
      await fsMod.link(tempPath, candidate);
      await fsMod.unlink(tempPath).catch(() => {});
      return { ok: true, savedPath: candidate };
    } catch (err) {
      if (err?.code === "EEXIST") {
        if (!allowAutoRename) {
          return { ok: false, exists: true, targetPath: candidate };
        }
        continue;
      }
      if (["EXDEV", "EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"].includes(err?.code)) {
        try {
          const fh = await fsMod.open(candidate, "wx");
          try {
            const data = await fsMod.readFile(tempPath);
            await fh.writeFile(data);
          } finally {
            await fh.close();
          }
          await fsMod.unlink(tempPath).catch(() => {});
          return { ok: true, savedPath: candidate };
        } catch (wxErr) {
          if (wxErr?.code === "EEXIST") {
            if (!allowAutoRename) {
              return { ok: false, exists: true, targetPath: candidate };
            }
            continue;
          }
          throw wxErr;
        }
      }
      throw err;
    }
  }
  throw new Error("无法为下载文件分配唯一保存路径");
}
`;

const nodeVerifyExports = new Function(`${DOWNLOAD_VERIFY_HELPER_SRC}\nreturn { verifyDownloadedFile, commitTempFileAtomically };`)();
export const verifyDownloadedFileNode = nodeVerifyExports.verifyDownloadedFile;
export const commitTempFileAtomicallyNode = nodeVerifyExports.commitTempFileAtomically;

// ============================================================
// ego-browser 异步脚本执行器
// ============================================================

export async function runEgoScript(
  jsBody,
  payload,
  { extraHelpers = "", site = "default", timeoutMs = 0, onChildSpawn = null } = {},
) {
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

  const ownedSpaceIds = listOwnedSpaces(site);
  const fullPayload = {
    ...payload,
    __site: safeSiteKey(site),
    __ownedSpaceIds: ownedSpaceIds,
    __allowExternalSpace: Boolean(payload?.allowExternalSpace),
  };

  const wrappedRaw = String.raw`
const PAYLOAD = ${JSON.stringify(fullPayload)};
const MARKER = ${JSON.stringify(RESULT_MARKER)};
let __activeTask = null;
let __activeTaskOwned = false;
let __createdSpaceId = null;
let __closedSpaceId = null;

class SpaceAccessError extends Error {
  constructor(actionRequired, message, extra = {}) {
    super(message);
    this.name = "SpaceAccessError";
    this.actionRequired = actionRequired;
    this.extra = extra;
  }
}

function emitResult(obj) {
  const enriched = {
    ...obj,
    __runtimeMeta: {
      createdSpaceId: __createdSpaceId,
      closedSpaceId: __closedSpaceId,
      activeTaskOwned: __activeTaskOwned,
    },
  };
  const asciiJson = JSON.stringify(enriched).replace(/[\u0080-\uffff]/g, (ch) =>
    "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0")
  );
  console.log(MARKER + asciiJson);
}

async function finishActiveTask({ forceKeep = false } = {}) {
  if (!__activeTask) return { closed: false };
  if (forceKeep || PAYLOAD.keepSpace || !__activeTaskOwned) {
    return { closed: false, kept: true, owned: __activeTaskOwned };
  }
  const sid = __activeTask.spaceId;
  await __activeTask.finish({ keep: [] });
  __closedSpaceId = sid;
  __activeTask = null;
  return { closed: true, kept: false, owned: true, spaceId: sid };
}

async function openSpace(spaceId, name) {
  const ownedSet = new Set((PAYLOAD.__ownedSpaceIds || []).map(Number));
  let task;
  let createdNew = false;

  if (spaceId === null || spaceId === undefined) {
    task = await taskSpace(name || "法学检索任务");
    __activeTaskOwned = true;
    __createdSpaceId = task.spaceId;
    createdNew = true;
  } else {
    const sid = Number(spaceId);
    const entry = (await listTaskSpaces()).find((s) => s.id === sid);
    if (!entry) {
      throw new SpaceAccessError(
        "SPACE_NOT_FOUND",
        "指定的 TaskSpace (" + sid + ") 不存在或已关闭，已停止执行以防止会话断裂。请重新执行 login-check 获取有效 spaceId。",
        { spaceId: sid }
      );
    }
    const isOwned = ownedSet.has(sid);
    if (!isOwned && !PAYLOAD.__allowExternalSpace) {
      throw new SpaceAccessError(
        "REFUSE_UNOWNED_SPACE",
        "拒绝接管非本工具站点登记的 TaskSpace (" + sid + ", ownership=" + entry.ownership + ")。如需显式复用外部空间，请传入 --allow-external-space。",
        { spaceId: sid, ownership: entry.ownership }
      );
    }
    if (entry.ownership === "user") {
      task = await claimTaskSpace(sid);
    } else if (entry.ownership === "agentDelegatedToUser") {
      task = await takeOverTaskSpace(sid);
    } else {
      task = await taskSpace(sid);
    }
    __activeTaskOwned = isOwned;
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
  return { task, page, createdNew, owned: __activeTaskOwned };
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

${DOWNLOAD_VERIFY_HELPER_SRC}

${extraHelpers}

try {
${jsBody}
} catch (err) {
  if (err && err.name === "SpaceAccessError") {
    emitResult({
      ok: false,
      actionRequired: err.actionRequired,
      ...(err.extra || {}),
      error: err.message,
    });
    process.exitCode = 1;
  } else {
    try { await finishActiveTask(); } catch {}
    emitResult({
      ok: false,
      spaceId: __activeTask?.spaceId,
      spaceKept: !!(__activeTask && (PAYLOAD.keepSpace || !__activeTaskOwned)),
      error: err?.message || String(err),
      stack: err?.stack,
    });
    process.exitCode = 1;
  }
}
`;

  const wrapped = toAsciiEscaped(wrappedRaw);
  const proc = await execEgoBrowser(binInfo, ["nodejs"], {
    input: wrapped,
    timeout: timeoutMs,
    onSpawn: onChildSpawn,
  });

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
      const parsed = JSON.parse(jsonLine);
      const meta = parsed.__runtimeMeta;
      delete parsed.__runtimeMeta;
      if (meta?.createdSpaceId !== null && meta?.createdSpaceId !== undefined) {
        registerOwnedSpace(site, meta.createdSpaceId);
      }
      if (meta?.closedSpaceId !== null && meta?.closedSpaceId !== undefined) {
        unregisterOwnedSpace(site, meta.closedSpaceId);
      }
      return parsed;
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

export async function closeTaskSpaceById(spaceId, { site = "default", allowExternalSpace = false } = {}) {
  if (spaceId === null || spaceId === undefined) {
    throw new Error("close 命令需要传入 --space-id <N>");
  }
  const sid = Number(spaceId);
  const owned = listOwnedSpaces(site).includes(sid);
  if (!owned && !allowExternalSpace) {
    return {
      ok: false,
      closed: false,
      spaceId: sid,
      actionRequired: "REFUSE_UNOWNED_SPACE",
      error: `拒绝关闭非本站点 (${safeSiteKey(site)}) 登记的 TaskSpace (${sid})。如确需关闭外部空间，请传入 --allow-external-space。`,
    };
  }

  const res = await runEgoScript(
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
        __closedSpaceId = PAYLOAD.spaceId;
        emitResult({ ok: true, closed: true, spaceId: PAYLOAD.spaceId });
      }
    `,
    { spaceId: sid, allowExternalSpace },
    { site },
  );
  if (res?.ok && owned) {
    unregisterOwnedSpace(site, sid);
  }
  return res;
}

// ============================================================
// 跨进程租约锁、串行僵锁回收与限流/验证码双冷却账本
// ============================================================

function getGuardPaths(site) {
  const key = safeSiteKey(site);
  return {
    lockPath: path.join(RATE_GUARD_DIR, `${key}.lock`),
    reclaimLockPath: path.join(RATE_GUARD_DIR, `${key}.reclaim.lock`),
    statePath: path.join(RATE_GUARD_DIR, `${key}.state.json`),
    stateLockPath: path.join(RATE_GUARD_DIR, `${key}.state.lock`),
  };
}

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function readLockJson(lockPath) {
  try {
    if (!fs.existsSync(lockPath)) return null;
    const raw = fs.readFileSync(lockPath, "utf8");
    const parsed = JSON.parse(raw);
    const st = fs.statSync(lockPath);
    return { ...parsed, mtimeMs: st.mtimeMs };
  } catch {
    try {
      const st = fs.statSync(lockPath);
      return { legacy: true, lockId: null, pid: null, childPid: null, heartbeatAt: st.mtimeMs, mtimeMs: st.mtimeMs };
    } catch {
      return null;
    }
  }
}

function inspectSiteLock(site) {
  const { lockPath } = getGuardPaths(site);
  const info = readLockJson(lockPath);
  if (!info) return { locked: false, stale: false, info: null };
  const now = Date.now();
  const lastBeat = Number(info.heartbeatAt) || Number(info.acquiredAt) || Number(info.mtimeMs) || 0;
  const beatExpired = now - lastBeat > LOCK_STALE_HEARTBEAT_MS;
  const sameHost = !info.hostname || info.hostname === os.hostname();

  if (info.legacy) {
    const stale = now - info.mtimeMs > 240000;
    return { locked: !stale, stale, info };
  }

  if (sameHost) {
    const parentAlive = isPidAlive(info.pid);
    const childAlive = info.childPid ? isPidAlive(info.childPid) : false;
    if (parentAlive || childAlive) {
      return { locked: true, stale: false, info, parentAlive, childAlive };
    }
    return { locked: false, stale: true, info, parentAlive: false, childAlive: false };
  }

  return { locked: !beatExpired, stale: beatExpired, info };
}

function readGuardStateUnlocked(statePath) {
  const empty = {
    history: [],
    lastFinishedAt: 0,
    rateLimitCooldownUntil: 0,
    rateLimitReason: null,
    captchaCooldownUntil: 0,
    captchaReason: null,
  };
  try {
    if (!fs.existsSync(statePath)) return empty;
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
    const now = Date.now();
    const history = Array.isArray(parsed.history) ? parsed.history.filter((ts) => now - ts <= TEN_MINUTES_MS) : [];
    const legacyUntil = Number(parsed.cooldownUntil) || 0;
    const rateLimitCooldownUntil = Math.max(Number(parsed.rateLimitCooldownUntil) || 0, legacyUntil);
    const rateLimitReason = parsed.rateLimitReason || (legacyUntil > 0 ? parsed.cooldownReason || null : null);
    return {
      history,
      lastFinishedAt: Number(parsed.lastFinishedAt) || 0,
      rateLimitCooldownUntil,
      rateLimitReason,
      captchaCooldownUntil: Number(parsed.captchaCooldownUntil) || 0,
      captchaReason: parsed.captchaReason || null,
    };
  } catch {
    return empty;
  }
}

function updateGuardStateSafe(site, mutator) {
  fs.mkdirSync(RATE_GUARD_DIR, { recursive: true });
  const { statePath, stateLockPath } = getGuardPaths(site);
  return withShortFileLockSync(stateLockPath, () => {
    const cur = readGuardStateUnlocked(statePath);
    const next = mutator(cur) || cur;
    const tmpPath = `${statePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), "utf8");
    try {
      fs.renameSync(tmpPath, statePath);
    } catch {
      fs.writeFileSync(statePath, JSON.stringify(next, null, 2), "utf8");
      try { fs.unlinkSync(tmpPath); } catch {}
    }
    return next;
  });
}

export function getRateGuardStatus(site = "pkulaw") {
  const { statePath } = getGuardPaths(site);
  const state = readGuardStateUnlocked(statePath);
  const lockStatus = inspectSiteLock(site);
  const now = Date.now();
  const inRateLimitCooldown = state.rateLimitCooldownUntil > now;
  const inCaptchaCooldown = state.captchaCooldownUntil > now;
  const inCooldown = inRateLimitCooldown || inCaptchaCooldown;
  const effectiveUntil = Math.max(state.rateLimitCooldownUntil, state.captchaCooldownUntil);
  return {
    site,
    locked: lockStatus.locked,
    lockHolderPid: lockStatus.locked ? lockStatus.info?.pid ?? null : null,
    recentRequests10m: state.history.length,
    lastFinishedAt: state.lastFinishedAt || null,
    inCooldown,
    inRateLimitCooldown,
    rateLimitRemainingSec: inRateLimitCooldown ? Math.ceil((state.rateLimitCooldownUntil - now) / 1000) : 0,
    rateLimitReason: inRateLimitCooldown ? state.rateLimitReason : null,
    inCaptchaCooldown,
    captchaRemainingSec: inCaptchaCooldown ? Math.ceil((state.captchaCooldownUntil - now) / 1000) : 0,
    captchaReason: inCaptchaCooldown ? state.captchaReason : null,
    cooldownRemainingSec: inCooldown ? Math.ceil((effectiveUntil - now) / 1000) : 0,
    cooldownReason: inRateLimitCooldown ? state.rateLimitReason : (inCaptchaCooldown ? state.captchaReason : null),
  };
}

export function recordSiteCooldown(site = "pkulaw", { rateLimited = false, captchaRequired = false, cooldownSec = 0, reason = null } = {}) {
  return updateGuardStateSafe(site, (cur) => {
    const now = Date.now();
    if (rateLimited) {
      const sec = cooldownSec > 0 ? cooldownSec : 600;
      cur.rateLimitCooldownUntil = Math.max(cur.rateLimitCooldownUntil, now + sec * 1000);
      cur.rateLimitReason = reason || "触发网站限流风控，建议冷却后重试或回退元典智库";
    }
    if (captchaRequired) {
      const sec = cooldownSec > 0 ? cooldownSec : 180;
      cur.captchaCooldownUntil = Math.max(cur.captchaCooldownUntil, now + sec * 1000);
      cur.captchaReason = reason || "触发人机验证，请手动完成后继续或回退元典智库";
    }
    return cur;
  });
}

export function clearSiteCooldown(site = "pkulaw", { scope = "all" } = {}) {
  const mode = String(scope || "all").toLowerCase();
  updateGuardStateSafe(site, (cur) => {
    if (mode === "captcha") {
      cur.captchaCooldownUntil = 0;
      cur.captchaReason = null;
    } else if (mode === "rate_limit") {
      cur.rateLimitCooldownUntil = 0;
      cur.rateLimitReason = null;
    } else {
      cur.rateLimitCooldownUntil = 0;
      cur.rateLimitReason = null;
      cur.captchaCooldownUntil = 0;
      cur.captchaReason = null;
    }
    return cur;
  });
  return { cleared: true, site, scope: mode };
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
  const { lockPath, reclaimLockPath, statePath } = getGuardPaths(site);

  const checkCooldownBlocked = (st) => {
    const now = Date.now();
    const rateActive = st.rateLimitCooldownUntil > now;
    const capActive = st.captchaCooldownUntil > now;
    if (!ignoreCooldown && (rateActive || capActive)) {
      const until = Math.max(st.rateLimitCooldownUntil, st.captchaCooldownUntil);
      return {
        allowed: false,
        inCooldown: true,
        inRateLimitCooldown: rateActive,
        inCaptchaCooldown: capActive,
        cooldownRemainingSec: Math.ceil((until - now) / 1000),
        cooldownReason: rateActive
          ? (st.rateLimitReason || "触发限流风控冷却")
          : (st.captchaReason || "触发人机验证冷却"),
        recentRequests10m: st.history.length,
        waitedMs: 0,
        setChildPid() {},
        release() {},
      };
    }
    return null;
  };

  const preBlocked = checkCooldownBlocked(readGuardStateUnlocked(statePath));
  if (preBlocked) return preBlocked;

  const lockId = crypto.randomUUID();
  const lockStart = Date.now();
  let lockPayload = {
    lockId,
    pid: process.pid,
    childPid: null,
    hostname: os.hostname(),
    site: safeSiteKey(site),
    acquiredAt: Date.now(),
    heartbeatAt: Date.now(),
  };

  let acquired = false;
  while (!acquired) {
    try {
      lockPayload.acquiredAt = Date.now();
      lockPayload.heartbeatAt = lockPayload.acquiredAt;
      const fd = fs.openSync(lockPath, "wx");
      fs.writeFileSync(fd, JSON.stringify(lockPayload), "utf8");
      fs.closeSync(fd);
      acquired = true;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      const inspection = inspectSiteLock(site);
      if (inspection.stale && inspection.info) {
        try {
          withShortFileLockSync(reclaimLockPath, () => {
            const recheck = inspectSiteLock(site);
            if (recheck.stale && recheck.info && recheck.info.lockId === inspection.info.lockId) {
              if (fs.existsSync(lockPath)) fs.unlinkSync(lockPath);
            }
          }, 1500);
          continue;
        } catch {
          // another competitor is reclaiming
        }
      }
      if (Date.now() - lockStart > lockTimeoutMs) {
        return {
          allowed: false,
          inCooldown: false,
          lockTimeout: true,
          cooldownReason: "等待前序同站点任务释放并发锁超时",
          waitedMs: Date.now() - lockStart,
          setChildPid() {},
          release() {},
        };
      }
      await new Promise((r) => setTimeout(r, 350 + Math.floor(Math.random() * 250)));
    }
  }

  const persistLockHeartbeat = () => {
    try {
      const cur = readLockJson(lockPath);
      if (!cur || cur.lockId !== lockId) return;
      lockPayload.heartbeatAt = Date.now();
      const tmp = `${lockPath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(lockPayload), "utf8");
      try {
        fs.renameSync(tmp, lockPath);
      } catch {
        fs.writeFileSync(lockPath, JSON.stringify(lockPayload), "utf8");
        try { fs.unlinkSync(tmp); } catch {}
      }
    } catch {
      // ignore
    }
  };

  const heartbeatTimer = setInterval(persistLockHeartbeat, LOCK_HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref();

  const releaseLockFile = () => {
    clearInterval(heartbeatTimer);
    try {
      const cur = readLockJson(lockPath);
      if (cur && cur.lockId === lockId && fs.existsSync(lockPath)) {
        fs.unlinkSync(lockPath);
      }
    } catch {
      // ignore
    }
  };

  let shuttingDown = false;
  const onSignal = async (sig) => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await terminateAllActiveChildrenAndWait(1500);
    } finally {
      releaseLockFile();
      process.exit(sig === "SIGINT" ? 130 : 143);
    }
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  const lockedBlocked = checkCooldownBlocked(readGuardStateUnlocked(statePath));
  if (lockedBlocked) {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    releaseLockFile();
    return { ...lockedBlocked, waitedMs: Date.now() - lockStart };
  }

  const state = readGuardStateUnlocked(statePath);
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
    lockId,
    recentRequests10m: state.history.length,
    waitedMs: Date.now() - lockStart,
    throttleWaitedMs,
    setChildPid(childPid) {
      lockPayload.childPid = childPid || null;
      persistLockHeartbeat();
    },
    release({ rateLimited = false, captchaRequired = false, cooldownSec = 0, reason = null } = {}) {
      if (released) return;
      released = true;
      process.removeListener("SIGINT", onSignal);
      process.removeListener("SIGTERM", onSignal);
      try {
        updateGuardStateSafe(site, (cur) => {
          const now = Date.now();
          cur.lastFinishedAt = now;
          cur.history = [...cur.history.filter((ts) => now - ts <= TEN_MINUTES_MS), now];
          if (rateLimited) {
            const sec = cooldownSec > 0 ? cooldownSec : 600;
            cur.rateLimitCooldownUntil = Math.max(cur.rateLimitCooldownUntil, now + sec * 1000);
            cur.rateLimitReason = reason || "触发网站限流风控，建议冷却后重试或回退元典智库";
          }
          if (captchaRequired) {
            const sec = cooldownSec > 0 ? cooldownSec : 180;
            cur.captchaCooldownUntil = Math.max(cur.captchaCooldownUntil, now + sec * 1000);
            cur.captchaReason = reason || "触发人机验证，请手动完成后继续或回退元典智库";
          }
          return cur;
        });
      } finally {
        releaseLockFile();
      }
    },
  };
}

// ============================================================
// 纯 Node 侧跨平台安全文件名与法律 RIS 离线兜底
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

export function buildLegalRis(items = []) {
  const list = Array.isArray(items) ? items : [items];
  return (
    list
      .filter(Boolean)
      .map((item) => {
        const csl = item.zoteroPayload?.cslJson || item.cslJson || item;
        const isLaw = csl.type === "legislation" || item.type === "法规" || item.type === "法条";
        const lines = [`TY  - ${isLaw ? "STAT" : "CASE"}`];
        if (csl.title) lines.push(`TI  - ${csl.title}`);
        if (csl.authority) lines.push(`PB  - ${csl.authority}`);
        if (csl.number) lines.push(`M1  - ${csl.number}`);
        const dateParts = csl.issued?.["date-parts"]?.[0];
        if (Array.isArray(dateParts) && dateParts.length > 0) {
          lines.push(`PY  - ${dateParts[0]}`);
          if (dateParts.length >= 3) {
            lines.push(
              `DA  - ${dateParts[0]}/${String(dateParts[1]).padStart(2, "0")}/${String(dateParts[2]).padStart(2, "0")}`,
            );
          }
        }
        if (csl.note) {
          for (const nl of String(csl.note).split(/\r?\n/).filter(Boolean)) {
            lines.push(`N1  - ${nl}`);
          }
        }
        const tags = item.zoteroPayload?.tags || item.tags || [];
        for (const t of tags) {
          if (t) lines.push(`KW  - ${t}`);
        }
        if (csl.URL) lines.push(`UR  - ${csl.URL}`);
        lines.push("ER  - ");
        return lines.join("\n");
      })
      .join("\n\n") + "\n"
  );
}

// ============================================================
// 元典智库零硬编码 Token 探测与 HTTPS 端点白名单校验
// ============================================================

export const OFFICIAL_YUANDIAN_HOST = "open.chineselaw.com";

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

export function validateYuandianEndpoint(rawUrl, { allowCustomEndpoint = false } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || "").trim());
  } catch {
    return {
      ok: false,
      isOfficial: false,
      endpointHost: null,
      actionRequired: "INVALID_YUANDIAN_ENDPOINT",
      error: `无效的元典 MCP 地址：${rawUrl}`,
    };
  }
  if (parsed.protocol !== "https:") {
    return {
      ok: false,
      isOfficial: false,
      endpointHost: parsed.host,
      actionRequired: "INVALID_YUANDIAN_ENDPOINT",
      error: `元典 MCP 地址必须使用 HTTPS 协议，当前为：${parsed.protocol}`,
    };
  }
  const isOfficial = parsed.hostname.toLowerCase() === OFFICIAL_YUANDIAN_HOST;
  if (!isOfficial && !allowCustomEndpoint) {
    return {
      ok: false,
      isOfficial: false,
      endpointHost: parsed.host,
      actionRequired: "CONFIRM_CUSTOM_YUANDIAN_ENDPOINT",
      error: `检测到非官方元典 MCP 目标主机（${parsed.host}，官方应为 ${OFFICIAL_YUANDIAN_HOST}）。为防止 Token 与法律文本泄露，默认拒绝发送；如确需访问自定义端点，请显式传入 --allow-custom-endpoint。`,
    };
  }
  return { ok: true, isOfficial, endpointHost: parsed.host, url: parsed.toString() };
}

export function resolveYuandianToken({ includeSecret = false } = {}) {
  const defaultUrl = process.env.YUANDIAN_MCP_URL?.trim() || "https://open.chineselaw.com/mcp";

  const envTok = stripBearer(process.env.YUANDIAN_API_TOKEN || process.env.YUANDIAN_TOKEN || "");
  if (!isPlaceholderToken(envTok)) {
    const ep = validateYuandianEndpoint(defaultUrl, { allowCustomEndpoint: true });
    return {
      configured: true,
      source: process.env.YUANDIAN_API_TOKEN ? "env:YUANDIAN_API_TOKEN" : "env:YUANDIAN_TOKEN",
      url: defaultUrl,
      endpointHost: ep.endpointHost,
      isOfficialEndpoint: ep.isOfficial,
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
        const finalUrl = entry.url || defaultUrl;
        const ep = validateYuandianEndpoint(finalUrl, { allowCustomEndpoint: true });
        return {
          configured: true,
          source: `mcp_config:${path.basename(cfgPath)}`,
          url: finalUrl,
          endpointHost: ep.endpointHost,
          isOfficialEndpoint: ep.isOfficial,
          tokenMasked: maskToken(tok),
          ...(includeSecret ? { token: tok } : {}),
        };
      }
    } catch {
      // ignore malformed config files
    }
  }

  const ep = validateYuandianEndpoint(defaultUrl, { allowCustomEndpoint: true });
  return {
    configured: false,
    source: null,
    url: defaultUrl,
    endpointHost: ep.endpointHost,
    isOfficialEndpoint: ep.isOfficial,
    tokenMasked: null,
    ...(includeSecret ? { token: null } : {}),
  };
}
