/**
 * 跨平台 ego-browser (ego lite) 共享运行时底座（零 npm 依赖，Node.js >= 18）。
 *
 * 实证设计要点：
 * - Windows CVE-2024-27980 适配：精确区分 .exe (shell: false) 与 .cmd/.bat (shell: true)。
 * - 纯 ASCII 往返通道：输入脚本与输出 JSON 均将非 ASCII 字符转为 \uXXXX，免疫 Windows CP936/CP437 乱码。
 * - 腾讯滑块真实可见性过滤：排除 y=-1000000 / opacity=0 的预加载隐藏容器（PKULaw 与 CNKI 通用）。
 * - 跨平台文件名与 Windows MAX_PATH (260 字符) 防溢出保护。
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const RESULT_MARKER = "__EGO_TOOLBOX_RESULT_JSON__";

export function toAsciiEscaped(str) {
  return String(str).replace(/[\u0080-\uffff]/g, (ch) => {
    return "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0");
  });
}

export function parseBool(v, defaultVal) {
  if (v === undefined) return defaultVal;
  if (typeof v === "boolean") return v;
  const s = String(v).toLowerCase();
  if (["true", "1", "yes", "y"].includes(s)) return true;
  if (["false", "0", "no", "n"].includes(s)) return false;
  return defaultVal;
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
    const raw = fs.readFileSync(path.resolve(urlsFile), "utf8").trim();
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
        "2. 打开 ego lite 并完成首次 Onboarding（该步骤会将 ego-browser 注册到系统 PATH）。",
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
  return findCommandOnSystem("ego-browser", [
    path.join(os.homedir(), ".local", "bin", "ego-browser"),
  ]);
}

export function resolveZoteroMcpStatus() {
  const zoteroBin = findCommandOnSystem("zotero-mcp", [
    path.join(os.homedir(), ".local", "bin", "zotero-mcp"),
  ]);
  const uvxBin = findCommandOnSystem("uvx", [
    path.join(os.homedir(), ".local", "bin", "uvx"),
  ]);
  return {
    optional: true,
    zoteroMcpFound: zoteroBin.found,
    zoteroMcpPath: zoteroBin.binPath,
    uvxFound: uvxBin.found,
    recommendation: zoteroBin.found
      ? "已检测到 zotero-mcp，推荐在 MCP 配置中启用（ZOTERO_LOCAL=true）以实现检索结果一键入库与挂载 PDF。"
      : "未检测到 zotero-mcp（可选增强）。未安装时将自动导出标准 .ris/.bib 书目文件；如需一键入库 Zotero，建议运行 `uv tool install zotero-mcp` 并配置本地 Zotero MCP。",
  };
}

export function execEgoBrowser(binInfo, args, options = {}) {
  return spawnSync(binInfo.binPath, args, {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
    windowsHide: true,
    shell: binInfo.needsShell,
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
 * - closeSpace(spaceId)
 * - detectVisibleCaptcha(page)
 * - sanitizeFilenameForCrossPlatform(rawName, targetDir, fallbackExt)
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

async function detectVisibleCaptcha(page) {
  return await page.evaluate(() => {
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
  });
}

function sanitizeFilenameForCrossPlatform(rawName, targetDir, fallbackExt) {
  const baseOnly = String(rawName || "").replace(/^.*[\\/]/, "");
  const extMatch = baseOnly.match(/(\.[A-Za-z0-9]{1,8})$/);
  const ext = extMatch ? extMatch[1] : "." + fallbackExt;
  let stem = extMatch ? baseOnly.slice(0, -ext.length) : baseOnly;
  stem = stem.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/\s+/g, " ").trim();
  stem = stem.replace(/[. ]+$/g, "");
  if (!stem) stem = "document";
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(stem)) {
    stem = "_" + stem;
  }
  const dirLen = (targetDir || "").length + 1;
  const maxStemLen = Math.max(24, Math.min(90, 220 - dirLen - ext.length));
  if (stem.length > maxStemLen) {
    const codeMatch = stem.match(/(\(FBM-[^)]+\))$/);
    const suffix = codeMatch ? codeMatch[1] : "";
    const headLen = Math.max(12, maxStemLen - suffix.length - 1);
    stem = stem.slice(0, headLen).replace(/[. ]+$/g, "") + (suffix ? "_" + suffix : "");
  }
  return stem + ext;
}

${extraHelpers}

try {
${jsBody}
} catch (err) {
  emitResult({ ok: false, error: err?.message || String(err), stack: err?.stack });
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
