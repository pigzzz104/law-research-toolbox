#!/usr/bin/env node
/**
 * 中国知网 (CNKI) 跨平台浏览器自动化检索、引用生成、期刊分析与 PDF 下载工具
 * 基于共享 ego-runtime.mjs（Node.js >= 18，零 npm 依赖，macOS / Windows 通用）。
 */

import fs from "node:fs";
import path from "node:path";
import {
  acquireSiteRateGuard,
  clearSiteCooldown,
  closeTaskSpaceById,
  ensureZoteroRunning,
  getRateGuardStatus,
  loadTargetsFromOpts,
  parseBool,
  parseCliArgs,
  parseIntOpt,
  probeZoteroLocalApi,
  readTextFileSmart,
  runDoctor,
  runEgoScript,
} from "./ego-runtime.mjs";

const CLSCI_JOURNALS = [
  "中国社会科学",
  "中国法学",
  "法学研究",
  "中外法学",
  "法学家",
  "法商研究",
  "现代法学",
  "法律科学",
  "法律科学(西北政法大学学报)",
  "政法论坛",
  "法制与社会发展",
  "政治与法律",
  "环球法律评论",
  "比较法研究",
  "法学评论",
  "行政法学研究",
  "中国刑事法杂志",
  "法学",
  "华东政法大学学报",
  "当代法学",
  "政法论丛",
  "法律适用",
  "国家检察官学院学报",
];

const USAGE = `中国知网 (CNKI) 浏览器自动化检索工具 (cnki.mjs)

用法:
  node cnki.mjs <命令> [选项]

命令:
  doctor         检查运行环境（Node.js 版本、ego-browser 运行态、并发冷却与可选 zotero-mcp）
  ensure-zotero  检查 Zotero 桌面端与本地 API 是否就绪，未运行时自动后台启动并等待就绪
  clear-cooldown 清除本地记录的知网验证冷却期
  login-check    检查知网机构/个人登录态；未登录时打开页面并移交用户手动登录
  wait-login     在用户手动登录或过验证码后复核登录态并接管会话
  search         基础/高级检索（支持学术期刊/学位论文 + CSSCI/北大核心/CLSCI 筛选 + 排序翻页）
  detail         提取单篇/多篇论文完整元数据并自动生成无DOI的 GB/T 7714 与法学脚注
  cite           将 detail/search 导出的 JSON 批量生成去DOI引文清单、.ris 与 .bib 书目文件
  journal        通过 CNKI 出版来源导航查询目标期刊影响因子、核心收录、栏目与最新目录
  download       下载论文官方 PDF（默认校验 %PDF- 文件头防误存拦截页，支持 --format caj）
  close          关闭并清理 ego-browser 任务空间

通用选项:
  --space-id <N>         复用已有的 ego-browser TaskSpace ID
  --keep-space           命令结束后不关闭 TaskSpace
  --allow-external-space 显式授权复用或关闭非本站点登记的 TaskSpace
  --timeout <ms>         页面导航超时毫秒数（默认 30000）
  --ignore-cooldown      忽略本地记录的冷却期强制继续
  --no-throttle          跳过跨命令串行节流等待（仅调试用）
  --allow-partial        上游结果不完整时显式授权部分处理
  --overwrite            单篇 --out 目标已存在时显式允许覆盖
  --out <path>           保存 JSON 结果到绝对路径

search 选项:
  --type <kind>          文献库：journal(学术期刊, 默认) | thesis(学位论文) | doctor(博士) | master(硕士) | all(总库)
  --q <text>             第1检索词（必填其一：--q / --journal / --author）
  --field <code|name>    第1检索字段：SU(主题, 默认) | TKA(篇关摘) | TI(篇名) | KY(关键词) | FT(全文) | AU(作者) | AF(作者单位) | LY(文献来源) | AB(摘要) | FU(基金)
  --q2 <text>            第2检索词（配 --field2 与 --op2 AND|OR|NOT）
  --field2 <code|name>   第2检索字段（默认 SU）
  --op2 <AND|OR|NOT>     第2词逻辑关系（默认 AND）
  --journal <name>       按刊名（文献来源 LY）精确限定，如 "法学研究"
  --author <name>        按作者（AU）限定
  --source <list>        核心来源筛选（逗号分隔，仅 journal 有效）：CSSCI,HX(北大核心),AMI,SCI,EI,CSCD,WJCI
  --clsci                仅保留/优先筛选 22 种 CLSCI 法学核心期刊（自动勾选 CSSCI 并标记 isClsci）
  --year-from <YYYY>     起始年份，如 2021
  --year-to <YYYY>       截止年份，如 2026
  --sort <mode>          排序：relevance(相关度) | date-desc(发表时间) | cite-desc(被引) | download-desc(下载)
  --page <N>             页码（从 1 开始，默认 1）
  --limit <N>            返回条数上限（默认 20）

detail / download 选项:
  --url <url>            论文详情页 URL，可重复传入多次
  --urls-file <path>     包含 URL 列表的文本或检索结果 JSON 文件路径
  --delay <ms>           批量节流间隔（detail 默认 2200，download 默认 3000）
  --format <pdf|caj>     下载格式：pdf(默认) | caj
  --out-dir <dir>        下载保存目录（绝对路径）
  --out <file>           单篇下载保存的完整绝对路径

cite 选项（纯本地处理，无需浏览器）:
  --in <json>            detail 或 search 命令生成的 JSON 文件路径
  --ris <path.ris>       导出标准 RIS 文件（Zotero / EndNote / NoteExpress 通用）
  --bib <path.bib>       导出标准 BibTeX 文件
  --md <path.md>         导出 Markdown 引文与核验清单（GB/T 7714 去 DOI + 法学脚注）

journal 选项:
  --name <刊名>          目标期刊名称，如 "法学研究"、"中国法学"
  --limit <N>            返回最新一期目录篇数上限（默认 15）
`;

function stripDoi(text) {
  if (!text) return "";
  return String(text)
    .replace(/\s*DOI\s*[:：]\s*\S+/gi, "")
    .replace(/\s*https?:\/\/(dx\.)?doi\.org\/\S+/gi, "")
    .trim();
}

function normalizeAuthors(authors) {
  if (!authors) return [];
  if (Array.isArray(authors)) {
    return [...new Set(authors.map((a) => String(a).replace(/\d+$/g, "").trim()).filter(Boolean))];
  }
  return [...new Set(String(authors).split(/[;；,，\s]+/).map((a) => a.replace(/\d+$/g, "").trim()).filter(Boolean))];
}

function parseIssueMeta(topTip, dateStr) {
  const raw = String(topTip || "");
  // 例如: "法制博览 . 2026 (33) : 160-162" 或 "法学研究 . 2025 , 47 (02) : 3-22"
  const m = raw.match(/^([^.]+?)\s*\.\s*(\d{4})(?:\s*,\s*(\d+))?\s*\(\s*0?(\d+[A-Za-z]?)\s*\)(?:\s*:\s*([0-9\-–—+]+))?/);
  const year = m?.[2] || (String(dateStr || "").match(/\d{4}/)?.[0] || "");
  const volume = m?.[3] || "";
  const issue = m?.[4] || "";
  const pages = m?.[5] || "";
  const journal = m?.[1]?.trim() || "";
  return { journal, year, volume, issue, pages };
}

function formatAuthorsForGbt(authors) {
  const list = normalizeAuthors(authors);
  if (list.length === 0) return "佚名";
  if (list.length <= 3) return list.join(", ");
  return list.slice(0, 3).join(", ") + ", 等";
}

function formatAuthorsForLaw(authors) {
  const list = normalizeAuthors(authors);
  if (list.length === 0) return "佚名";
  if (list.length <= 3) return list.join("、");
  return list.slice(0, 3).join("、") + "等";
}

function buildCitationsForItem(item, index = 1) {
  const title = stripDoi(item.title || "");
  const authors = normalizeAuthors(item.authors || item.author);
  const meta = parseIssueMeta(item.topTip, item.date || item.year);
  const journal = item.journal || item.source || meta.journal || "";
  const year = item.year || meta.year || "";
  const volume = item.volume || meta.volume || "";
  const issue = item.issue || meta.issue || "";
  const pages = item.pages || meta.pages || "";
  const isThesis = /硕士|博士|学位论文/.test((item.dbType || "") + " " + (item.docType || ""));

  let gbt = "";
  let lawFootnote = "";
  const degree = isThesis
    ? (/博士/.test((item.dbType || "") + " " + (item.docType || "")) ? "博士学位论文" : "硕士学位论文")
    : "";
  const school = isThesis ? (journal || (item.orgs?.[0] || "")) : "";
  if (isThesis) {
    gbt = `[${index}] ${formatAuthorsForGbt(authors)}. ${title}[D]. ${school}, ${year}.`;
    lawFootnote = `${formatAuthorsForLaw(authors)}：《${title}》，${school}${year}年${degree}。`;
  } else {
    const volIssue = volume && issue ? `${volume}(${issue})` : issue ? `(${issue})` : volume;
    const pagePart = pages ? `: ${pages}` : "";
    gbt = `[${index}] ${formatAuthorsForGbt(authors)}. ${title}[J]. ${journal}, ${year}${volIssue ? ", " + volIssue : ""}${pagePart}.`;
    const firstPage = pages ? pages.split(/[-–—]/)[0] : "";
    lawFootnote = `${formatAuthorsForLaw(authors)}：《${title}》，《${journal}》${year}年${issue ? "第" + issue + "期" : ""}${firstPage ? "，第" + firstPage + "页" : ""}。`;
  }

  const yearNum = year && /^\d{4}/.test(String(year)) ? Number(String(year).slice(0, 4)) : null;
  const cslJson = Object.fromEntries(
    Object.entries({
      type: isThesis ? "thesis" : "article-journal",
      title,
      author: authors.length > 0 ? authors.map((a) => ({ literal: a })) : undefined,
      "container-title": isThesis ? undefined : (journal || undefined),
      publisher: isThesis ? (school || undefined) : undefined,
      genre: isThesis ? degree : undefined,
      issued: yearNum ? { "date-parts": [[yearNum]] } : undefined,
      volume: volume || undefined,
      issue: issue || undefined,
      page: pages || undefined,
      abstract: item.abstract || undefined,
      URL: item.url || item.href || undefined,
      language: "zh-CN",
    }).filter(([, v]) => v !== undefined && v !== null && v !== ""),
  );

  const rawUrl = item.url || item.href || "";
  const fnMatch = rawUrl.match(/[?&](?:filename|FileName)=([^&]+)/i);
  const dbMatch = rawUrl.match(/[?&](?:dbname|DbName|dbcode|DbCode)=([^&]+)/i);
  const stableId = fnMatch ? `${(dbMatch?.[1] || "").toUpperCase()}:${fnMatch[1].toUpperCase()}` : "";
  const dedupeKey = stableId
    ? `cnki|${stableId}`
    : [
        "cnki",
        title.replace(/\s+/g, ""),
        authors[0] || "",
        year || "",
        (isThesis ? school : journal).replace(/\s+/g, ""),
      ].join("|");

  return {
    citationGbt: stripDoi(gbt),
    citationLaw: stripDoi(lawFootnote),
    parsedMeta: { journal, year, volume, issue, pages },
    dedupeKey,
    dedupeQuery: title || stableId,
    cslJson,
    zoteroItem: {
      itemType: isThesis ? "thesis" : "journalArticle",
      title,
      creators: authors.map((a) => ({ creatorType: "author", name: a })),
      publicationTitle: isThesis ? undefined : journal,
      university: isThesis ? school : undefined,
      date: year,
      volume: volume || undefined,
      issue: issue || undefined,
      pages: pages || undefined,
      abstractNote: item.abstract || undefined,
      tags: Array.isArray(item.keywords) ? item.keywords : [],
      url: item.url || item.href || undefined,
    },
  };
}

function buildRis(items) {
  const blocks = items.map((it) => {
    const { parsedMeta } = buildCitationsForItem(it);
    const authors = normalizeAuthors(it.authors || it.author);
    const isThesis = /硕士|博士|学位论文/.test((it.dbType || "") + " " + (it.docType || ""));
    const lines = [];
    lines.push(`TY  - ${isThesis ? "THES" : "JOUR"}`);
    if (it.title) lines.push(`TI  - ${stripDoi(it.title)}`);
    for (const a of authors) lines.push(`AU  - ${a}`);
    if (parsedMeta.journal) lines.push(`${isThesis ? "PB" : "JO"}  - ${parsedMeta.journal}`);
    if (parsedMeta.year) lines.push(`PY  - ${parsedMeta.year}`);
    if (parsedMeta.volume) lines.push(`VL  - ${parsedMeta.volume}`);
    if (parsedMeta.issue) lines.push(`IS  - ${parsedMeta.issue}`);
    if (parsedMeta.pages) {
      const [sp, ep] = parsedMeta.pages.split(/[-–—]/);
      if (sp) lines.push(`SP  - ${sp.trim()}`);
      if (ep) lines.push(`EP  - ${ep.trim()}`);
    }
    if (it.abstract) lines.push(`AB  - ${String(it.abstract).replace(/\r?\n/g, " ").trim()}`);
    if (Array.isArray(it.keywords)) {
      for (const kw of it.keywords) lines.push(`KW  - ${kw}`);
    }
    if (it.url || it.href) lines.push(`UR  - ${it.url || it.href}`);
    lines.push("ER  - ");
    return lines.join("\n");
  });
  return blocks.join("\n\n") + "\n";
}

function buildBibtex(items) {
  return (
    items
      .map((it, idx) => {
        const { parsedMeta } = buildCitationsForItem(it, idx + 1);
        const authors = normalizeAuthors(it.authors || it.author);
        const isThesis = /硕士|博士|学位论文/.test((it.dbType || "") + " " + (it.docType || ""));
        const key = `cnki_${parsedMeta.year || "nd"}_${idx + 1}`;
        const fields = [
          `  title = {${stripDoi(it.title || "")}}`,
          `  author = {${authors.join(" and ")}}`,
          isThesis ? `  school = {${parsedMeta.journal}}` : `  journal = {${parsedMeta.journal}}`,
          parsedMeta.year ? `  year = {${parsedMeta.year}}` : null,
          parsedMeta.volume ? `  volume = {${parsedMeta.volume}}` : null,
          parsedMeta.issue ? `  number = {${parsedMeta.issue}}` : null,
          parsedMeta.pages ? `  pages = {${parsedMeta.pages}}` : null,
        ].filter(Boolean);
        return `@${isThesis ? "phdthesis" : "article"}{${key},\n${fields.join(",\n")}\n}`;
      })
      .join("\n\n") + "\n"
  );
}

const CNKI_HELPERS = String.raw`
const CLSCI_SET = new Set(${JSON.stringify(CLSCI_JOURNALS)});

function isClsciSource(sourceName) {
  const s = String(sourceName || "").replace(/\s+/g, "").trim();
  if (!s) return false;
  for (const j of CLSCI_SET) {
    if (s === j || s.startsWith(j + "(") || s.startsWith(j + "（")) return true;
  }
  return false;
}

async function detectCnkiAuthAndCaptcha(page) {
  const domCaptcha = await detectVisibleCaptcha(page);
  const info = await page.evaluate(() => {
    const url = location.href;
    const title = document.title;
    const header = document.querySelector('#Ecp_top_login_layer, .ecp_tn-header, header, .header-box, .top-nav') || document.body;
    const headerText = (header?.innerText || "").replace(/\s+/g, " ").trim().slice(0, 300);
    // 识别个人登录账号或高校/机构登录名
    const userEl = document.querySelector('#Ecp_header_username, .ecp_tn-header .user-name, #Ecp_top_login_layer .username');
    const orgEl = document.querySelector('#Ecp_top_login_layer .org-name, .ecp_tn-header .org, #Ecp_header_orgname');
    let orgName = orgEl?.innerText?.trim() || null;
    if (!orgName) {
      const m = headerText.match(/([\u4e00-\u9fa5]{2,20}(?:大学|学院|研究院|研究所|图书馆|法院|检察院|学会|中心))/);
      if (m) orgName = m[1];
    }
    const userName = userEl?.innerText?.trim() || null;
    const onVerifyPage = /\/verify\/home|captchaType=/i.test(url) || /安全验证/.test(title);
    const onLoginPage = !onVerifyPage && (/login\.cnki\.net|fsso\.cnki\.net|passport|carsi/i.test(url) || /用户登录|机构登录|CARSI/.test(title));
    const hasLogout = /退出|注销/.test(headerText);
    const loggedIn = !onVerifyPage && !onLoginPage && (!!orgName || !!userName || hasLogout);
    return { url, title, loggedIn, orgName, userName, onLoginPage, onVerifyPage, headerSample: headerText.slice(0, 140) };
  }).catch(() => ({ url: "", title: "", loggedIn: false, orgName: null, userName: null, onLoginPage: false, onVerifyPage: false, headerSample: "" }));
  return { ...info, captchaRequired: domCaptcha || !!info.onVerifyPage };
}
`;

function runCnki(jsBody, payload, { onChildSpawn = null } = {}) {
  return runEgoScript(jsBody, payload, { extraHelpers: CNKI_HELPERS, site: "cnki", onChildSpawn });
}

function normalizeFieldCode(f) {
  const map = {
    "主题": "SU", "SU": "SU",
    "篇关摘": "TKA", "TKA": "TKA",
    "篇名": "TI", "TI": "TI",
    "关键词": "KY", "KY": "KY",
    "全文": "FT", "FT": "FT",
    "作者": "AU", "AU": "AU",
    "第一作者": "FI", "FI": "FI",
    "作者单位": "AF", "AF": "AF",
    "基金": "FU", "FU": "FU",
    "摘要": "AB", "AB": "AB",
    "文献来源": "LY", "期刊": "LY", "刊名": "LY", "LY": "LY",
    "分类号": "CLC", "CLC": "CLC",
  };
  const s = String(f || "SU").trim();
  return map[s.toUpperCase()] || map[s] || "SU";
}

function normalizeSourceKeys(raw) {
  if (!raw) return [];
  const map = {
    CSSCI: "CSI", CSI: "CSI",
    HX: "HX", 北大核心: "HX", 核心: "HX",
    AMI: "AMI",
    SCI: "SI", SI: "SI",
    EI: "EI",
    CSCD: "CSD", CSD: "CSD",
    WJCI: "LYBSM", LYBSM: "LYBSM",
  };
  return [
    ...new Set(
      String(raw)
        .split(/[,，\s]+/)
        .map((s) => map[s.trim().toUpperCase()] || map[s.trim()])
        .filter(Boolean),
    ),
  ];
}

async function main() {
  const { cmd, opts } = parseCliArgs(process.argv, USAGE, {
    multiFlags: ["url"],
    boolFlags: [
      "keep-space",
      "clsci",
      "no-start",
      "allow-external-space",
      "no-throttle",
      "ignore-cooldown",
      "allow-partial",
      "overwrite",
      "help",
    ],
  });

  if (cmd === "doctor") {
    const doc = await runDoctor("cnki-search");
    doc.zoteroMcp.runtime = await probeZoteroLocalApi(1200);
    doc.rateLimitGuard = getRateGuardStatus("cnki");
    console.log(JSON.stringify(doc, null, 2));
    if (!doc.ok) process.exitCode = 1;
    return;
  }

  if (cmd === "clear-cooldown") {
    const res = clearSiteCooldown("cnki", { scope: "all" });
    console.log(JSON.stringify({ ok: true, ...res, status: getRateGuardStatus("cnki") }, null, 2));
    return;
  }

  if (cmd === "ensure-zotero") {
    const waitTimeout = parseIntOpt(opts.timeout, 25000, "timeout");
    const autoStart = opts["no-start"] ? false : parseBool(opts["auto-start"], true);
    const res = await ensureZoteroRunning({ timeoutMs: waitTimeout, autoStart });
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exitCode = 1;
    return;
  }

  if (cmd === "cite") {
    if (!opts.in) throw new Error("cite 命令需要传入 --in <detail_or_search.json>");
    const raw = JSON.parse(readTextFileSmart(opts.in));
    const srcItems = Array.isArray(raw) ? raw : raw.items || raw.rows || [];
    const seen = new Set();
    const deduped = [];
    for (const it of srcItems) {
      const key = (it.title || "").replace(/\s+/g, "") + "|" + (it.date || it.year || "");
      if (!it.title || seen.has(key)) continue;
      seen.add(key);
      deduped.push(it);
    }
    const enriched = deduped.map((it, idx) => ({
      index: idx + 1,
      title: stripDoi(it.title),
      authors: normalizeAuthors(it.authors || it.author),
      ...buildCitationsForItem(it, idx + 1),
    }));

    const written = {};
    if (opts.ris) {
      const p = path.resolve(opts.ris);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, buildRis(deduped), "utf8");
      written.ris = p;
    }
    if (opts.bib) {
      const p = path.resolve(opts.bib);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, buildBibtex(deduped), "utf8");
      written.bib = p;
    }
    if (opts.md) {
      const p = path.resolve(opts.md);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const mdLines = [
        "# 参考文献引文与核验清单",
        "",
        `- 文献总数：${enriched.length} 篇（已自动去重并清除 DOI 字段）`,
        "",
        "## 一、GB/T 7714-2015 格式（已去 DOI）",
        "",
        ...enriched.map((e) => e.citationGbt),
        "",
        "## 二、中国法学会法学引注规范（脚注格式）",
        "",
        ...enriched.map((e) => `${e.index}. ${e.citationLaw}`),
        "",
      ];
      fs.writeFileSync(p, mdLines.join("\n"), "utf8");
      written.md = p;
    }
    const outObj = { ok: true, count: enriched.length, written, citations: enriched };
    if (opts.out) {
      const p = path.resolve(opts.out);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, JSON.stringify(outObj, null, 2), "utf8");
    }
    console.log(JSON.stringify(outObj, null, 2));
    return;
  }

  const spaceId = parseIntOpt(opts["space-id"], null, "space-id");
  const keepSpace = parseBool(opts["keep-space"], false);
  const allowExternalSpace = parseBool(opts["allow-external-space"], false);
  const allowPartial = parseBool(opts["allow-partial"], false);
  const overwrite = parseBool(opts.overwrite, false);
  const ignoreCooldown = parseBool(opts["ignore-cooldown"], false);
  const noThrottle = parseBool(opts["no-throttle"], false);
  const timeout = parseIntOpt(opts.timeout, 30000, "timeout");
  const guardedCommands = new Set(["search", "detail", "journal", "download"]);
  let guard = null;
  let result;

  if (guardedCommands.has(cmd)) {
    guard = await acquireSiteRateGuard("cnki", {
      minGapMs: 1500,
      maxGapMs: 3000,
      burstThreshold: 12,
      burstMinGapMs: 3000,
      burstMaxGapMs: 5500,
      ignoreCooldown,
      noThrottle,
    });
    if (!guard.allowed) {
      const blocked = {
        ok: false,
        captchaCooldown: !!guard.inCaptchaCooldown,
        lockTimeout: !!guard.lockTimeout,
        cooldownRemainingSec: guard.cooldownRemainingSec || 0,
        recentRequests10m: guard.recentRequests10m || 0,
        actionRequired: guard.inCooldown ? "WAIT_COOLDOWN_OR_LOGIN" : "WAIT_CONCURRENT_LOCK",
        message: guard.inCooldown
          ? `中国知网当前处于验证冷却期（剩余约 ${guard.cooldownRemainingSec} 秒；原因：${guard.cooldownReason}）。请完成验证后执行 wait-login 或 clear-cooldown。`
          : `中国知网跨进程串行保护：${guard.cooldownReason}。请避免并发复用同一任务空间。`,
      };
      console.log(JSON.stringify(blocked, null, 2));
      process.exitCode = 1;
      return;
    }
  }

  try {

  if (cmd === "close") {
    result = await closeTaskSpaceById(spaceId, { site: "cnki", allowExternalSpace });
  } else if (cmd === "login-check") {
    result = await runCnki(
      String.raw`
        const { task, page } = await openSpace(PAYLOAD.spaceId, "中国知网检索");
        await page.goto("https://kns.cnki.net/kns8s/AdvSearch", { timeout: PAYLOAD.timeout });
        await waitForDomReady(page, PAYLOAD.timeout);
        await page.waitForTimeout(2000);
        const auth = await detectCnkiAuthAndCaptcha(page);
        if (!auth.loggedIn || auth.captchaRequired) {
          if (!auth.loggedIn && !auth.onLoginPage && !auth.captchaRequired) {
            await page.evaluate(() => {
              const a = [...document.querySelectorAll('a')].find(el => /^(个人登录|登录|机构登录)$/.test(el.innerText.trim()) && el.offsetParent !== null);
              a?.click();
            });
            await page.waitForTimeout(1500);
          }
          await task.handOff();
          emitResult({
            ok: true,
            spaceId: task.spaceId,
            ...auth,
            actionRequired: auth.captchaRequired ? "USER_SOLVE_CAPTCHA" : "USER_MANUAL_LOGIN",
            message: auth.captchaRequired
              ? "检测到中国知网人机验证，请在浏览器窗口中手动完成后告知继续。"
              : "未检测到知网机构或个人登录态。已打开登录入口并移交控制权，请手动登录（支持账号密码、微信扫码或 CARSI 高校机构认证）后告知继续。",
          });
        } else {
          const fin = await finishActiveTask();
          emitResult({
            ok: true,
            spaceId: task.spaceId,
            spaceKept: !fin.closed,
            ...auth,
            message: "中国知网已处于可用登录态" + (auth.orgName ? "（机构：" + auth.orgName + "）" : "") + (auth.userName ? "（账号：" + auth.userName + "）" : ""),
          });
        }
      `,
      { spaceId, timeout, keepSpace, allowExternalSpace },
    );
  } else if (cmd === "wait-login") {
    if (spaceId === null) throw new Error("wait-login 命令需要传入 --space-id <N>");
    result = await runCnki(
      String.raw`
        const { task, page } = await openSpace(PAYLOAD.spaceId, "中国知网检索");
        await page.waitForTimeout(1000);
        let auth = await detectCnkiAuthAndCaptcha(page);
        if (!auth.loggedIn && !auth.captchaRequired) {
          await page.goto("https://kns.cnki.net/kns8s/AdvSearch", { timeout: PAYLOAD.timeout });
          await waitForDomReady(page, PAYLOAD.timeout);
          await page.waitForTimeout(2000);
          auth = await detectCnkiAuthAndCaptcha(page);
        }
        const verified = auth.loggedIn && !auth.captchaRequired;
        if (!verified) await task.handOff();
        emitResult({
          ok: verified,
          spaceId: task.spaceId,
          spaceKept: true,
          ...auth,
          actionRequired: verified ? undefined : (auth.captchaRequired ? "USER_SOLVE_CAPTCHA" : "USER_MANUAL_LOGIN"),
          message: verified
            ? "中国知网登录态核验通过" + (auth.orgName ? "（机构：" + auth.orgName + "）" : "")
            : (auth.captchaRequired ? "仍存在人机验证，已重新移交控制权，请手动完成后告知继续。" : "仍未检测到登录态，已重新移交控制权，请完成登录后告知继续。"),
        });
      `,
      { spaceId, timeout, allowExternalSpace },
    );
    if (result?.ok) clearSiteCooldown("cnki", { scope: "captcha" });
  } else if (cmd === "search") {
    const docType = (opts.type || "journal").toLowerCase();
    const clsciOnly = parseBool(opts.clsci, false);
    const sourceKeys = normalizeSourceKeys(opts.source);
    if (clsciOnly && !sourceKeys.includes("CSI")) sourceKeys.push("CSI");

    const conditions = [];
    if (opts.q) conditions.push({ field: normalizeFieldCode(opts.field || "SU"), value: opts.q, op: "AND" });
    if (opts.q2) conditions.push({ field: normalizeFieldCode(opts.field2 || "SU"), value: opts.q2, op: (opts.op2 || "AND").toUpperCase() });
    if (opts.journal) conditions.push({ field: "LY", value: opts.journal, op: "AND" });
    if (opts.author) conditions.push({ field: "AU", value: opts.author, op: "AND" });
    if (conditions.length === 0) throw new Error("search 命令至少需要 --q、--journal 或 --author 之一");

    const yearFrom = opts["year-from"] ? String(opts["year-from"]).trim() : "";
    const yearTo = opts["year-to"] ? String(opts["year-to"]).trim() : "";
    const sort = opts.sort || null;
    const pageNum = parseIntOpt(opts.page, 1, "page");
    const limit = parseIntOpt(opts.limit, 20, "limit");

    result = await runCnki(
      String.raw`
        const { task, page } = await openSpace(PAYLOAD.spaceId, "中国知网检索");
        await page.goto("https://kns.cnki.net/kns8s/AdvSearch", { timeout: PAYLOAD.timeout });
        await waitForDomReady(page, PAYLOAD.timeout);
        await page.waitForTimeout(2000);
        const initAuth = await detectCnkiAuthAndCaptcha(page);
        if (initAuth.captchaRequired) {
          await task.handOff();
          emitResult({ ok: false, spaceId: task.spaceId, captchaRequired: true, actionRequired: "USER_SOLVE_CAPTCHA", message: "触发人机验证，请手动完成后继续。" });
        } else {
          // 1. 切换文献库分类 Tab（学术期刊 / 学位论文 / 博士 / 硕士 / 总库）
          const tabMap = { journal: "学术期刊", thesis: "学位论文", doctor: "博士", master: "硕士", all: "总库" };
          const targetTab = tabMap[PAYLOAD.docType] || "学术期刊";
          if (targetTab !== "总库") {
            await page.evaluate((tabName) => {
              const a = [...document.querySelectorAll('a[name="classify"]')].find(el => el.innerText.trim() === tabName);
              a?.click();
            }, targetTab);
            await page.waitForTimeout(1800);
          }

          // 2. 填充检索条件行（最多支持 3 行）
          const condLogs = await page.evaluate(async (conds) => {
            const logs = [];
            const rows = [...document.querySelectorAll('.grade-search-content dd')].filter(dd => dd.querySelector('input[type="text"]'));
            for (let i = 0; i < Math.min(conds.length, rows.length); i++) {
              const dd = rows[i];
              const c = conds[i];
              // 设置逻辑关系（第 2 行起）
              if (i > 0 && c.op) {
                const logicItems = [...dd.querySelectorAll('.logical .sort-list li, .logical li')];
                const logicMatch = logicItems.find(li => li.innerText.trim().toUpperCase() === c.op || li.querySelector('a')?.getAttribute('value')?.toUpperCase() === c.op);
                if (logicMatch) {
                  dd.querySelector('.logical .sort-default')?.click();
                  await new Promise(r => setTimeout(r, 150));
                  (logicMatch.querySelector('a') || logicMatch).click();
                  await new Promise(r => setTimeout(r, 150));
                }
              }
              // 设置字段类型（SU/TKA/TI/KY/AU/LY 等）
              const fieldItems = [...dd.querySelectorAll('.reopt .sort-list li')];
              const fieldMatch = fieldItems.find(li => li.getAttribute('data-val') === c.field);
              if (fieldMatch) {
                dd.querySelector('.reopt .sort-default')?.click();
                await new Promise(r => setTimeout(r, 150));
                (fieldMatch.querySelector('a') || fieldMatch).click();
                await new Promise(r => setTimeout(r, 150));
              }
              const inp = dd.querySelector('input[type="text"]');
              if (inp) {
                inp.value = c.value;
                inp.dispatchEvent(new Event('input', { bubbles: true }));
                inp.dispatchEvent(new Event('change', { bubbles: true }));
                logs.push({ row: i + 1, field: c.field, value: c.value, op: c.op, fieldSelected: !!fieldMatch });
              }
            }
            return logs;
          }, PAYLOAD.conditions);

          // 3. 设置时间范围（学术期刊使用 起始年/结束年 框，总库/学位论文使用 #datebox0/#datebox1）
          if (PAYLOAD.yearFrom || PAYLOAD.yearTo) {
            await page.evaluate(({ y1, y2 }) => {
              const startYearInp = document.querySelector('input[placeholder="起始年"]');
              const endYearInp = document.querySelector('input[placeholder="结束年"]');
              if (startYearInp || endYearInp) {
                if (startYearInp && y1) {
                  startYearInp.value = String(y1).slice(0, 4);
                  startYearInp.dispatchEvent(new Event('input', { bubbles: true }));
                  startYearInp.dispatchEvent(new Event('change', { bubbles: true }));
                }
                if (endYearInp && y2) {
                  endYearInp.value = String(y2).slice(0, 4);
                  endYearInp.dispatchEvent(new Event('input', { bubbles: true }));
                  endYearInp.dispatchEvent(new Event('change', { bubbles: true }));
                }
              } else {
                const d0 = document.querySelector('#datebox0');
                const d1 = document.querySelector('#datebox1');
                if (d0 && y1) {
                  d0.value = /^\d{4}$/.test(y1) ? (y1 + "-01-01") : y1;
                  d0.dispatchEvent(new Event('input', { bubbles: true }));
                  d0.dispatchEvent(new Event('change', { bubbles: true }));
                }
                if (d1 && y2) {
                  d1.value = /^\d{4}$/.test(y2) ? (y2 + "-12-31") : y2;
                  d1.dispatchEvent(new Event('input', { bubbles: true }));
                  d1.dispatchEvent(new Event('change', { bubbles: true }));
                }
              }
            }, { y1: PAYLOAD.yearFrom, y2: PAYLOAD.yearTo });
          }

          // 4. 勾选来源类别复选框（CSSCI/北大核心/AMI/SCI/EI/CSCD）
          const sourceLogs = [];
          if (PAYLOAD.sourceKeys.length > 0 && PAYLOAD.docType === "journal") {
            const checked = await page.evaluate((keys) => {
              const res = [];
              for (const k of keys) {
                const cb = document.querySelector('input[type="checkbox"][key="' + k + '"]');
                if (cb && cb.offsetParent !== null) {
                  if (!cb.checked) cb.click();
                  res.push({ key: k, ok: true, checked: cb.checked });
                } else {
                  res.push({ key: k, ok: false, reason: "当前频道未显示来源复选框 " + k });
                }
              }
              return res;
            }, PAYLOAD.sourceKeys);
            sourceLogs.push(...checked);
          }

          // 5. 提交检索
          await page.evaluate(() => {
            const btn = document.querySelector('input.btn-search, button.btn-search');
            btn?.click();
          });
          await page.waitForTimeout(3800);

          // 6. 排序
          let sortRes = { applied: false };
          if (PAYLOAD.sort) {
            const sortLabels = { relevance: ["相关度"], "date-desc": ["发表时间"], "cite-desc": ["被引"], "download-desc": ["下载"] }[PAYLOAD.sort] || [];
            sortRes = await page.evaluate((labels) => {
              const items = [...document.querySelectorAll('#orderList li, .order-group li')].filter(el => el.offsetParent !== null);
              const match = items.find(li => labels.some(lb => li.innerText.trim().includes(lb)));
              if (!match) return { applied: false, reason: "未找到排序按钮", available: items.map(x => x.innerText.trim()) };
              (match.querySelector('a') || match).click();
              return { applied: true, matched: match.innerText.trim() };
            }, sortLabels);
            if (sortRes.applied) await page.waitForTimeout(2600);
          }

          // 7. 翻页
          let pageRes = { paged: false };
          if (PAYLOAD.pageNum > 1) {
            pageRes = await page.evaluate((num) => {
              const link = [...document.querySelectorAll('.pagesnums a, #Page_next_top, .pages a')].find(a => a.innerText.trim() === String(num));
              if (link) { link.click(); return { paged: true, page: num }; }
              return { paged: false, reason: "未找到目标页码 " + num };
            }, PAYLOAD.pageNum);
            if (pageRes.paged) await page.waitForTimeout(2600);
          }

          const afterAuth = await detectCnkiAuthAndCaptcha(page);
          const extracted = await page.evaluate(({ limit, clsciOnly, clsciList }) => {
            const clsciSet = new Set(clsciList);
            const checkClsci = (src) => {
              const s = String(src || "").replace(/\s+/g, "").trim();
              for (const j of clsciSet) {
                if (s === j || s.startsWith(j + "(") || s.startsWith(j + "（")) return true;
              }
              return false;
            };
            const totalText = document.querySelector('.pagerTitleCell em, #countPageDiv, .pagerTitleCell')?.innerText?.replace(/\s+/g, ' ').trim() || null;
            const trs = [...document.querySelectorAll('table.result-table-list tbody tr')];
            const allRows = trs.map((tr) => {
              const a = tr.querySelector('td.name a.fz14');
              if (!a) return null;
              const source = tr.querySelector('td.source, td.unit, td.company')?.innerText?.replace(/\s+/g, ' ').trim() || "";
              const isClsci = checkClsci(source);
              return {
                title: a.innerText.replace(/\s+/g, ' ').trim(),
                href: a.href,
                author: tr.querySelector('td.author')?.innerText?.replace(/\s+/g, ' ').trim() || "",
                source,
                isClsci,
                date: tr.querySelector('td.date')?.innerText?.trim() || "",
                dbType: tr.querySelector('td.data')?.innerText?.trim() || "",
                citeCount: tr.querySelector('td.quote')?.innerText?.trim() || "0",
                downloadCount: tr.querySelector('td.download')?.innerText?.trim() || "0",
              };
            }).filter(Boolean);
            const filtered = clsciOnly ? allRows.filter(r => r.isClsci) : allRows;
            return {
              totalText,
              rawPageCount: allRows.length,
              clsciMatchedInPage: allRows.filter(r => r.isClsci).length,
              rows: filtered.slice(0, limit).map((r, i) => ({ index: i + 1, ...r })),
            };
          }, { limit: PAYLOAD.limit, clsciOnly: PAYLOAD.clsciOnly, clsciList: PAYLOAD.clsciList });

          let closedNow = false;
          if (afterAuth.captchaRequired) await task.handOff();
          else { const fin = await finishActiveTask(); closedNow = !!fin.closed; }

          emitResult({
            ok: !afterAuth.captchaRequired,
            spaceId: task.spaceId,
            spaceKept: !closedNow,
            loggedIn: afterAuth.loggedIn,
            orgName: afterAuth.orgName,
            captchaRequired: afterAuth.captchaRequired,
            actionRequired: afterAuth.captchaRequired ? "USER_SOLVE_CAPTCHA" : undefined,
            message: afterAuth.captchaRequired ? "检索过程中触发知网人机验证，已移交控制权，请手动完成后继续。" : undefined,
            query: { type: PAYLOAD.docType, conditions: PAYLOAD.conditions, sourceKeys: PAYLOAD.sourceKeys, clsciOnly: PAYLOAD.clsciOnly, yearFrom: PAYLOAD.yearFrom, yearTo: PAYLOAD.yearTo, sort: PAYLOAD.sort, page: PAYLOAD.pageNum },
            condLogs,
            sourceLogs,
            sortRes,
            pageRes,
            count: extracted.rows.length,
            ...extracted,
          });
        }
      `,
      { spaceId, keepSpace, allowExternalSpace, timeout, docType, conditions, sourceKeys, clsciOnly, clsciList: CLSCI_JOURNALS, yearFrom, yearTo, sort, pageNum, limit },
      { onChildSpawn: (pid) => guard?.setChildPid(pid) },
    );
  } else if (cmd === "detail") {
    const loaded = loadTargetsFromOpts(opts.url, opts["urls-file"], { allowPartial });
    if (loaded.blocked) {
      result = {
        ok: false,
        upstreamIncomplete: true,
        upstreamStatus: loaded.upstreamStatus,
        skippedCount: loaded.skippedCount,
        actionRequired: "UPSTREAM_INCOMPLETE",
        error: "上游检索结果不完整或失败，默认拒绝继续提取详情。如确需处理已取得的部分链接，请传入 --allow-partial。",
      };
    } else {
    const targets = loaded.targets;
    if (targets.length === 0) throw new Error("detail 命令需要至少一个 --url 或 --urls-file");
    const delay = parseIntOpt(opts.delay, 2200, "delay");
    result = await runCnki(
      String.raw`
        const { task, page } = await openSpace(PAYLOAD.spaceId, "中国知网检索");
        const items = [];
        let stoppedForAuth = null;
        for (let i = 0; i < PAYLOAD.targets.length; i++) {
          const target = PAYLOAD.targets[i];
          const u = target.url;
          if (i > 0) await page.waitForTimeout(PAYLOAD.delay);
          await page.goto(u, { timeout: PAYLOAD.timeout });
          await waitForDomReady(page, PAYLOAD.timeout);
          await page.waitForTimeout(2200);
          const auth = await detectCnkiAuthAndCaptcha(page);
          if (auth.captchaRequired || auth.onLoginPage) {
            stoppedForAuth = { index: i, url: u, ...auth };
            await task.handOff();
            break;
          }
          const doc = await page.evaluate(() => {
            const title = document.querySelector('.wx-tit h1')?.innerText?.replace(/\s+/g, ' ').trim() || document.title;
            const hasDetailDom = Boolean(document.querySelector('.wx-tit h1, #ChDivSummary, #authorpart, .top-tip'));
            const orgs = [...document.querySelectorAll('.orgn a, .wx-tit h3:not(#authorpart) a')].map(e => e.innerText.trim()).filter(Boolean);
            const orgSet = new Set(orgs);
            const authorNodes = document.querySelectorAll('#authorpart a').length > 0
              ? [...document.querySelectorAll('#authorpart a')]
              : [...document.querySelectorAll('#authorpart span')];
            const authors = authorNodes
              .map(e => e.innerText.replace(/\d+$/g, '').trim())
              .filter(t => t && t.length < 30 && !orgSet.has(t));
            const abstractText = document.querySelector('#ChDivSummary, .abstract-text')?.innerText?.replace(/\s+/g, ' ').trim() || "";
            const keywords = [...document.querySelectorAll('.keywords a')].map(e => e.innerText.replace(/[;；]+$/, '').trim()).filter(Boolean);
            const topTip = document.querySelector('.top-tip')?.innerText?.replace(/查看该刊数据库收录来源/g, '').replace(/\s+/g, ' ').trim() || "";
            const funds = [...document.querySelectorAll('.funds a, .funds span')]
              .map(e => e.innerText.replace(/\s+/g, ' ').replace(/[;；、，,.\s]+$/g, '').trim())
              .filter(Boolean);
            const metaText = [...document.querySelectorAll('.top-space, .row, .row-1, .row-2')].map(r => r.innerText.replace(/\s+/g, ' ').trim()).join(" | ");
            const clcMatch = metaText.match(/分类号[：:]\s*([A-Z0-9.;]+)/);
            const pubTimeMatch = metaText.match(/在线公开时间[：:]\s*([\d\-: ]+)/);
            const hasPdf = !!document.querySelector('#pdfDown');
            const hasCaj = !!document.querySelector('#cajDown');
            return {
              url: location.href,
              hasDetailDom,
              title,
              authors: [...new Set(authors)],
              orgs: [...new Set(orgs)],
              topTip,
              abstract: abstractText,
              keywords,
              funds: [...new Set(funds)],
              clc: clcMatch ? clcMatch[1] : null,
              onlinePubTime: pubTimeMatch ? pubTimeMatch[1].trim() : null,
              hasPdf,
              hasCaj,
            };
          });
          const reqFn = (u.match(/[?&](?:filename|FileName)=([^&]+)/i)?.[1] || "").toUpperCase();
          const gotFn = (String(doc.url || "").match(/[?&](?:filename|FileName)=([^&]+)/i)?.[1] || "").toUpperCase();
          const expectedTitle = String(target.meta?.title || "").replace(/\s+/g, "");
          const actualTitle = String(doc.title || "").replace(/\s+/g, "");
          let identityCheck = "unverified_single_url";
          let identityMismatch = false;
          if (!doc.hasDetailDom) {
            identityCheck = "non_detail_page";
            identityMismatch = true;
          } else if (reqFn && gotFn && reqFn !== gotFn) {
            identityCheck = "filename_mismatch";
            identityMismatch = true;
          } else if (expectedTitle && actualTitle && !actualTitle.includes(expectedTitle.slice(0, 12)) && !expectedTitle.includes(actualTitle.slice(0, 12))) {
            identityCheck = "title_mismatch";
            identityMismatch = true;
          } else if (reqFn || expectedTitle) {
            identityCheck = "verified";
          }
          items.push({
            ...doc,
            requestedUrl: u,
            identityCheck,
            identityMismatch,
            ok: !identityMismatch,
          });
        }
        let closedNow = false;
        if (!stoppedForAuth) {
          const fin = await finishActiveTask();
          closedNow = !!fin.closed;
        }
        emitResult({
          ok: !stoppedForAuth && items.every(it => !it.identityMismatch),
          spaceId: task.spaceId,
          spaceKept: !closedNow,
          actionRequired: stoppedForAuth ? (stoppedForAuth.captchaRequired ? "USER_SOLVE_CAPTCHA" : "USER_MANUAL_LOGIN") : undefined,
          message: stoppedForAuth ? (stoppedForAuth.captchaRequired ? "获取详情时触发人机验证，已移交控制权。" : "需要登录知网，已移交控制权。") : undefined,
          count: items.length,
          stoppedForAuth,
          items,
        });
      `,
      { spaceId, keepSpace, allowExternalSpace, timeout, targets, delay },
      { onChildSpawn: (pid) => guard?.setChildPid(pid) },
    );
    if (result && typeof result === "object") {
      if (loaded.upstreamStatus.upstreamIncomplete) {
        result.upstreamIncomplete = true;
        result.upstreamStatus = loaded.upstreamStatus;
        result.ok = false;
      }
      if (loaded.skippedCount > 0) result.skippedCount = loaded.skippedCount;
      if (Array.isArray(result.items)) {
        result.items = result.items.map((it, idx) => ({
          ...it,
          ...buildCitationsForItem(it, idx + 1),
        }));
      }
    }
    }
  } else if (cmd === "journal") {
    if (!opts.name) throw new Error("journal 命令需要传入 --name <期刊名>，如 --name \"法学研究\"");
    const limit = parseIntOpt(opts.limit, 15, "limit");
    result = await runCnki(
      String.raw`
        const { task, page } = await openSpace(PAYLOAD.spaceId, "中国知网期刊导航");
        await page.goto("https://navi.cnki.net/knavi/journals/index", { timeout: PAYLOAD.timeout });
        await waitForDomReady(page, PAYLOAD.timeout);
        await page.waitForTimeout(1500);
        const initAuth = await detectCnkiAuthAndCaptcha(page);
        if (initAuth.captchaRequired) {
          await task.handOff();
          emitResult({
            ok: false,
            spaceId: task.spaceId,
            spaceKept: true,
            captchaRequired: true,
            actionRequired: "USER_SOLVE_CAPTCHA",
            message: "访问知网期刊导航触发人机验证，已移交控制权，请手动完成后继续。",
          });
        } else {
          await page.waitForSelector("#txt_1_value1", { state: "visible", timeout: 15000 });
          await page.fill("#txt_1_value1", PAYLOAD.name);
          await page.evaluate(() => {
            const btn = document.querySelector("#btnSearch");
            if (btn) btn.click();
          });
          await page.waitForTimeout(2800);
          const list = await page.evaluate((targetName) => {
            const cards = [...document.querySelectorAll('.re_brief, .list_tup li, .result-con-l li, .search-list li, dd')].map(el => {
              const a = el.querySelector('a[href*="/knavi/detail"], a[href*="journals/"]');
              if (!a) return null;
              const text = el.innerText.replace(/\s+/g, ' ').trim();
              const titleLine = (el.querySelector('h1, h2, h3, .tit, a')?.innerText || "").split(/\n/)[0].trim();
              const compIf = text.match(/复合影响因子[：:]\s*([\d.]+)/)?.[1] || null;
              const normIf = text.match(/综合影响因子[：:]\s*([\d.]+)/)?.[1] || null;
              return { title: titleLine, href: a.href, compositeIF: compIf, comprehensiveIF: normIf, summary: text.slice(0, 180) };
            }).filter(x => x && x.href && /detail/.test(x.href));
            // 优先精确匹配刊名
            cards.sort((a, b) => (b.title === targetName ? 1 : 0) - (a.title === targetName ? 1 : 0));
            return cards;
          }, PAYLOAD.name);

          let detail = null;
          const best = list[0];
          if (best?.href) {
            await page.goto(best.href, { timeout: PAYLOAD.timeout });
            await waitForDomReady(page, PAYLOAD.timeout);
            await page.waitForTimeout(2400);
            detail = await page.evaluate((limit) => {
              const badges = [...document.querySelectorAll('.journalType span, .titbox span, .type span')].map(e => e.innerText.trim()).filter(Boolean);
              const baseInfo = [...document.querySelectorAll('#J_sumBtn-params p, .hostUnit, .infobox p, .baseinfo li')].map(e => e.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean);
              const columns = [...document.querySelectorAll('#CataLogContent dt, .catalog-list dt')].map(e => e.innerText.trim()).filter(Boolean);
              const seenHref = new Set();
              const toc = [];
              for (const dd of document.querySelectorAll('#CataLogContent dd, .catalog-list dd')) {
                const a = dd.querySelector('a[href*="article/abstract"], a');
                if (!a || !a.href || seenHref.has(a.href)) continue;
                seenHref.add(a.href);
                const title = a.innerText.replace(/\s+/g, ' ').trim();
                const author = dd.querySelector('.author, span.author')?.innerText?.replace(/\s+/g, ' ').trim() || "";
                const pages = dd.querySelector('.company, .page, span:last-child')?.innerText?.trim() || "";
                const fullLine = dd.innerText.replace(/\s+/g, ' ').trim();
                toc.push({ title, author, pages, line: fullLine.slice(0, 140), href: a.href });
                if (toc.length >= limit) break;
              }
              const activeIssue = document.querySelector('#J_issueTitle, .issue-title, .yearissue .active, .yearissue .current, #yearissue0 .active, .curr-issue')?.innerText?.replace(/\s+/g, ' ').trim() || null;
              const isOnlineFirst = columns.length === 0 && toc.some(t => /\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(t.pages || t.line || ""));
              return { url: location.href, issueTitle: activeIssue, isOnlineFirst, badges: [...new Set(badges)], baseInfo: [...new Set(baseInfo)].slice(0, 15), columns: [...new Set(columns)], toc };
            }, PAYLOAD.limit);
          }

          const afterAuth = await detectCnkiAuthAndCaptcha(page);
          const captchaRequired = afterAuth.captchaRequired;
          let closedNow = false;
          if (captchaRequired) await task.handOff();
          else { const fin = await finishActiveTask(); closedNow = !!fin.closed; }

          emitResult({
            ok: !captchaRequired && list.length > 0,
            spaceId: task.spaceId,
            spaceKept: !closedNow,
            captchaRequired,
            actionRequired: captchaRequired ? "USER_SOLVE_CAPTCHA" : undefined,
            queryName: PAYLOAD.name,
            matchedCount: list.length,
            candidates: list.slice(0, 5),
            selected: best || null,
            detail,
          });
        }
      `,
      { spaceId, keepSpace, allowExternalSpace, timeout, name: opts.name, limit },
      { onChildSpawn: (pid) => guard?.setChildPid(pid) },
    );
  } else if (cmd === "download") {
    const loaded = loadTargetsFromOpts(opts.url, opts["urls-file"], { allowPartial });
    if (loaded.blocked) {
      result = {
        ok: false,
        upstreamIncomplete: true,
        upstreamStatus: loaded.upstreamStatus,
        skippedCount: loaded.skippedCount,
        actionRequired: "UPSTREAM_INCOMPLETE",
        error: "上游检索结果不完整或失败，默认拒绝继续下载。如确需处理已取得的部分链接，请传入 --allow-partial。",
      };
    } else {
    const targets = loaded.targets;
    if (targets.length === 0) throw new Error("download 命令需要至少一个 --url 或 --urls-file");
    const format = (opts.format || "pdf").toLowerCase();
    if (!["pdf", "caj"].includes(format)) throw new Error(`不支持的下载格式: ${format}（支持 pdf | caj）`);
    const outDir = opts["out-dir"] ? path.resolve(opts["out-dir"]) : null;
    const outFile = opts.out ? path.resolve(opts.out) : null;
    if (!outDir && !outFile) throw new Error("download 命令需要指定 --out-dir <绝对目录> 或 --out <单文件绝对路径>");
    if (targets.length > 1 && outFile && !outDir) throw new Error("多篇下载请使用 --out-dir <绝对目录>");
    if (outFile && targets.length === 1 && !overwrite && fs.existsSync(outFile)) {
      result = {
        ok: false,
        actionRequired: "CONFIRM_OVERWRITE",
        targetPath: outFile,
        error: `目标文件已存在，默认拒绝覆盖以防丢失原件：${outFile}。如确需覆盖请显式传入 --overwrite。`,
      };
    } else {
    const delay = parseIntOpt(opts.delay, 3000, "delay");

    result = await runCnki(
      String.raw`
        const fsMod = await import("node:fs/promises");
        const pathMod = await import("node:path");
        const { task, page } = await openSpace(PAYLOAD.spaceId, "中国知网下载");
        const downloaded = [];
        let stoppedForAuth = null;

        for (let i = 0; i < PAYLOAD.targets.length; i++) {
          const target = PAYLOAD.targets[i];
          const u = target.url;
          if (i > 0) await page.waitForTimeout(PAYLOAD.delay);
          await page.goto(u, { timeout: PAYLOAD.timeout });
          await waitForDomReady(page, PAYLOAD.timeout);
          await page.waitForTimeout(2200);

          const auth = await detectCnkiAuthAndCaptcha(page);
          if (auth.captchaRequired || auth.onLoginPage) {
            stoppedForAuth = { index: i, url: u, ...auth };
            await task.handOff();
            break;
          }

          const btnInfo = await page.evaluate((fmt) => {
            const title = document.querySelector('.wx-tit h1')?.innerText?.replace(/\s+/g, ' ').trim() || "";
            const pdf = document.querySelector('#pdfDown');
            const caj = document.querySelector('#cajDown');
            const target = fmt === "caj" ? caj : pdf;
            return { url: location.href, title, hasPdf: !!pdf, hasCaj: !!caj, found: !!target, sel: fmt === "caj" ? "#cajDown" : "#pdfDown" };
          }, PAYLOAD.format);

          const reqFn = (u.match(/[?&](?:filename|FileName)=([^&]+)/i)?.[1] || "").toUpperCase();
          const gotFn = (String(btnInfo.url || "").match(/[?&](?:filename|FileName)=([^&]+)/i)?.[1] || "").toUpperCase();
          const expectedTitle = String(target.meta?.title || "").replace(/\s+/g, "");
          const actualTitle = String(btnInfo.title || "").replace(/\s+/g, "");
          let identityCheck = "unverified_single_url";
          let identityMismatch = false;
          if (!btnInfo.title) {
            identityCheck = "non_detail_page";
            identityMismatch = true;
          } else if (reqFn && gotFn && reqFn !== gotFn) {
            identityCheck = "filename_mismatch";
            identityMismatch = true;
          } else if (expectedTitle && actualTitle && !actualTitle.includes(expectedTitle.slice(0, 12)) && !expectedTitle.includes(actualTitle.slice(0, 12))) {
            identityCheck = "title_mismatch";
            identityMismatch = true;
          } else if (reqFn || expectedTitle) {
            identityCheck = "verified";
          }

          if (identityMismatch) {
            downloaded.push({
              url: u,
              actualUrl: btnInfo.url,
              actualTitle: btnInfo.title,
              ok: false,
              identityCheck,
              identityMismatch: true,
              error: "页面文献身份核对不通过（" + identityCheck + "），已中止该篇下载防错挂附件。",
            });
            continue;
          }

          if (!btnInfo.found) {
            downloaded.push({
              url: u,
              ok: false,
              identityCheck,
              error: PAYLOAD.format === "pdf" && btnInfo.hasCaj
                ? "该文献仅提供 CAJ 格式，无 PDF 下载链接"
                : "详情页未找到下载按钮（可能无权限或非标准文献页）",
              hasPdf: btnInfo.hasPdf,
              hasCaj: btnInfo.hasCaj,
            });
            continue;
          }

          const dlPromise = page.waitForEvent("download", { timeout: 25000 }).catch(e => ({ __err: e.message }));
          await page.evaluate((sel) => {
            const btns = [...document.querySelectorAll(sel)];
            const btn = btns.find(a => a.offsetParent !== null) || btns[0];
            if (btn) {
              btn.target = "_self";
              btn.click();
            }
          }, btnInfo.sel);
          const dl = await dlPromise;

          if (!dl || dl.__err) {
            await page.waitForTimeout(1500);
            const afterAuth = await detectCnkiAuthAndCaptcha(page);
            const tabs = await task.tabs();
            const popupNotice = tabs.map(t => t.title + " (" + t.url.slice(0, 80) + ")").join(" | ");
            const needAuth = afterAuth.captchaRequired || afterAuth.onLoginPage || /login|verify|captcha|order/i.test(popupNotice);
            downloaded.push({
              url: u,
              ok: false,
              error: dl?.__err || "未捕获下载事件（可能触发知网登录验证、拼图滑块或账号无下载权限）",
              tabs: popupNotice,
              captchaRequired: afterAuth.captchaRequired,
            });
            if (needAuth) {
              stoppedForAuth = { index: i, url: u, ...afterAuth, captchaRequired: afterAuth.captchaRequired || /verify|captcha/i.test(popupNotice) };
              await task.handOff();
              break;
            }
            continue;
          }

          const suggested = dl.suggestedFilename() || ((btnInfo.title || ("cnki_" + (i + 1))) + "." + PAYLOAD.format);
          const isSingleOut = Boolean(PAYLOAD.outFile && PAYLOAD.targets.length === 1);
          const effectiveDir = isSingleOut ? pathMod.dirname(PAYLOAD.outFile) : PAYLOAD.outDir;
          const safeName = sanitizeFilenameForCrossPlatform(suggested, effectiveDir, PAYLOAD.format);
          const targetPath = isSingleOut ? PAYLOAD.outFile : pathMod.join(PAYLOAD.outDir, safeName);
          await fsMod.mkdir(effectiveDir, { recursive: true });
          const tempPath = pathMod.join(effectiveDir, ".lrt_cnki_" + process.pid + "_" + Date.now() + "_" + i + ".tmp");

          try {
            await dl.saveAs(tempPath);
            const verify = await verifyDownloadedFile(fsMod, tempPath, PAYLOAD.format);
            if (!verify.ok) {
              await fsMod.unlink(tempPath).catch(() => {});
              downloaded.push({
                url: u,
                ok: false,
                identityCheck,
                format: PAYLOAD.format,
                suggestedFilename: suggested,
                ...verify,
              });
              continue;
            }
            const committed = await commitTempFileAtomically(fsMod, pathMod, tempPath, targetPath, {
              overwrite: PAYLOAD.overwrite,
              allowAutoRename: !isSingleOut,
            });
            if (!committed.ok) {
              await fsMod.unlink(tempPath).catch(() => {});
              downloaded.push({
                url: u,
                ok: false,
                actionRequired: "CONFIRM_OVERWRITE",
                targetPath: committed.targetPath,
                error: "目标文件已存在，拒绝覆盖原件：" + committed.targetPath,
              });
              continue;
            }
            downloaded.push({
              url: u,
              ok: true,
              identityCheck,
              format: PAYLOAD.format,
              suggestedFilename: suggested,
              savedPath: committed.savedPath,
              sizeBytes: verify.sizeBytes,
              detectedType: verify.detectedType,
              formatVerified: verify.formatVerified,
              contentVerified: verify.contentVerified,
              pdfHeaderVerified: PAYLOAD.format === "pdf" ? verify.formatVerified : undefined,
            });
          } catch (saveErr) {
            await fsMod.unlink(tempPath).catch(() => {});
            downloaded.push({ url: u, ok: false, error: saveErr?.message || String(saveErr) });
          }
        }

        let closedNow = false;
        if (!stoppedForAuth) {
          const fin = await finishActiveTask();
          closedNow = !!fin.closed;
        }
        emitResult({
          ok: !stoppedForAuth && downloaded.length > 0 && downloaded.every(d => d.ok),
          spaceId: task.spaceId,
          spaceKept: !closedNow,
          captchaRequired: !!stoppedForAuth?.captchaRequired,
          actionRequired: stoppedForAuth ? (stoppedForAuth.captchaRequired ? "USER_SOLVE_CAPTCHA" : "USER_MANUAL_LOGIN") : undefined,
          message: stoppedForAuth ? (stoppedForAuth.captchaRequired ? "下载过程中触发知网滑块验证，已移交控制权，请手动完成后继续。" : "知网需要登录或权限验证，已移交控制权。") : undefined,
          downloaded,
          stoppedForAuth,
        });
      `,
      { spaceId, keepSpace, allowExternalSpace, overwrite, timeout, targets, format, outDir, outFile, delay },
      { onChildSpawn: (pid) => guard?.setChildPid(pid) },
    );
    if (result && typeof result === "object") {
      if (loaded.upstreamStatus.upstreamIncomplete) {
        result.upstreamIncomplete = true;
        result.upstreamStatus = loaded.upstreamStatus;
        result.ok = false;
      }
      if (loaded.skippedCount > 0) result.skippedCount = loaded.skippedCount;
    }
    }
    }
  } else {
    throw new Error(`未知命令: ${cmd}（运行 --help 查看帮助）`);
  }

  if (guard) {
    const captchaRequired = !!(result?.captchaRequired || result?.stoppedForAuth?.captchaRequired);
    guard.release({
      captchaRequired,
      reason: result?.message || null,
    });
    if (result && typeof result === "object") {
      result.rateGuard = {
        throttleWaitedMs: guard.throttleWaitedMs || 0,
        recentRequests10m: (guard.recentRequests10m || 0) + 1,
      };
    }
  }
  } finally {
    if (guard) guard.release();
  }

  if (opts.out && cmd !== "download") {
    const outPath = path.resolve(opts.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(result, null, 2), "utf8");
  }
  console.log(JSON.stringify(result, null, 2));
  if (!result?.ok) process.exitCode = 1;
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2));
  process.exit(1);
});
