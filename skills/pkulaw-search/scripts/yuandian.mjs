#!/usr/bin/env node
/**
 * 元典智库开放平台 MCP (https://open.chineselaw.com/mcp) 跨平台零依赖回退检索客户端
 * 定位：作为北大法宝 V6（pkulaw.mjs）在限流风控、滑块受阻、无账号、未安装 ego lite 或需要语义/法条级检索时的无缝回退源。
 *
 * 安全设计：
 * - 零硬编码 Token！仅从环境变量 YUANDIAN_API_TOKEN / YUANDIAN_TOKEN 或本机 MCP 配置文件读取用户自备密钥。
 * - doctor / 日志输出严格脱敏，绝不打印明文 Token。
 */

import fs from "node:fs";
import path from "node:path";
import {
  buildLegalRis,
  parseBool,
  parseCliArgs,
  parseIntOpt,
  readTextFileSmart,
  resolveUniqueSavePathNode,
  resolveYuandianToken,
  sanitizeFilenameNode,
  validateYuandianEndpoint,
} from "./ego-runtime.mjs";

const USAGE = `元典智库开放平台回退检索工具 (yuandian.mjs)
用于北大法宝限流风控、无账号、未装 ego lite 或需要语义/法条级检索时的无缝回退（零 npm 依赖，macOS/Windows/Linux 通用）。

用法:
  node yuandian.mjs <命令> [选项]

命令:
  doctor         检查元典智库 Token 配置（脱敏）、接口连通性与剩余积分（查询积分不扣费）
  search-case    案例检索回退（支持权威案例 / 普通案例 / 自然语言语义检索）
  case-detail    提取案例完整正文、裁判分析、判决结果、分享链接及 Zotero 入库结构（支持导出原文 .txt）
  search-law     法规与法条检索回退（支持法规列表 / 法条关键词 / 法规语义检索）
  law-detail     提取法规全文或单条法条详情、历史版本及 Zotero 入库结构（支持导出原文 .txt）
  hall-detect    法律引用幻觉校验（自动核验文本中的法条与案号引用是否准确）

通用选项:
  --timeout <ms>            HTTP 请求超时毫秒数（默认 30000）
  --allow-custom-endpoint   允许向非官方 HTTPS 端点发送请求（默认仅限 open.chineselaw.com）
  --out <path>              保存 JSON 结果到绝对路径

search-case 选项:
  --mode <m>             检索模式：auto(默认) | authoritative(权威案例) | judicial(普通案例) | semantic(语义检索)
  --q <text>             全文关键词或自然语言查询（多个词用空格分隔）
  --title <text>         标题关键词
  --reasoning <text>     法院分析过程/本院认为关键词（自动切至 judicial 模式）
  --cited-law <text>     援引法条（如 "中华人民共和国民法典第五百六十三条"），可重复传入
  --case-no <text>       案号
  --company <text>       涉诉企业名称（judicial 模式）
  --court <name>         审理法院全称，可重复传入
  --court-level <lv>     法院层级（semantic 模式）：最高 | 高级 | 中级 | 基层
  --province <name>      省级行政区（如 上海、北京、最高），可重复传入
  --cause <name>         案由（如 买卖合同纠纷），可重复传入
  --category <name>      案件类别（如 民事案件、刑事案件、行政案件）
  --doc-type <type>      文书种类（判决书|裁定书|调解书|决定书），可重复传入
  --procedure <step>     审判程序（semantic 模式：一审|二审|再审审查|再审），可重复传入
  --authoritative        仅检索权威/指导/公报/参考/典型案例
  --sources <name>       权威案例来源（指导性案例|公报案例|参考案例|典型案例|参阅案例），可重复传入
  --search-mode <and|or> 关键词连接逻辑（默认 and）
  --date-from <yyyy-MM-dd>  裁判/结案日期起
  --date-to <yyyy-MM-dd>    裁判/结案日期止
  --limit <N>            返回条数上限（默认 10，最大 50）
  --page <N>             页码（仅 judicial 模式启用分页，从 1 开始）

case-detail 选项:
  --id <case_id>         元典案例 ID，可重复传入
  --case-no <案号>       按案号查询详情
  --kind <ptal|qwal>     案例类型提示：ptal(普通案例) | qwal(权威案例)
  --from-file <path>     从 search-case 导出的 JSON 批量读取 caseId/caseKind
  --save-dir <dir>       将抓取到的每篇案例全文导出为跨平台安全 .txt 文件至该目录

search-law 选项:
  --mode <m>             检索模式：regulation(整部法规, 默认) | article(法条关键词) | semantic(法条语义)
  --q <text>             关键词或自然语言查询
  --name <text>          法规名称（如 "民法典"）
  --effect-level <text>  效力级别（如 "法律"、"司法解释"，多个用空格分隔）
  --validity <text>      时效性（默认 "现行有效"，可选 失效/已被修改/部分失效/尚未生效）
  --region <text>        地域（如 "中央"、"上海"）
  --authority <text>     发布部门（如 "最高人民法院"）
  --pub-from / --pub-to <yyyy-MM-dd>  发布日期范围
  --eff-from / --eff-to <yyyy-MM-dd>  实施日期范围
  --search-mode <AND|OR> 关键词拼接模式（默认 AND）
  --limit <N>            返回条数上限（默认 10）

law-detail 选项:
  --id <id>              法规 ID 或法条 ID，可重复传入
  --name <法规全称>      按法规名称查询（配合 --article 可定位具体法条）
  --article <条号>       具体条号（如 "第五百六十三条" 或 "563"）
  --type <auto|law|article> 详情类型（默认 auto）
  --ref-date <yyyy-MM-dd>   历史有效版本参考日期
  --from-file <path>     从 search-law 导出的 JSON 批量读取 ID
  --save-dir <dir>       将法规/法条全文导出为 .txt 文件至该目录

hall-detect 选项:
  --text <text>             待核验文本（默认仅抽提结构化法律引用标识，不发原文）
  --in <path>               从文件读取待核验文本（默认仅抽提结构化引用标识）
  --allow-raw-text          允许发送未抽提原文（须同时传 --confirm-external-send）
  --confirm-external-send   确认向外部元典服务外发原文内容
`;

function stripEmpty(obj) {
  return Object.fromEntries(
    Object.entries(obj).filter(([, v]) => {
      if (v === undefined || v === null || v === "") return false;
      if (Array.isArray(v) && v.length === 0) return false;
      return true;
    }),
  );
}

function normalizeDateIso(raw) {
  if (raw === undefined || raw === null || raw === "") return { iso: null, dateParts: null };
  const s = String(raw).trim();
  const compact = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) {
    const [, y, m, d] = compact;
    return { iso: `${y}-${m}-${d}`, dateParts: [[Number(y), Number(m), Number(d)]] };
  }
  const m = s.match(/(\d{4})[.\-/年](\d{1,2})?(?:[.\-/月](\d{1,2}))?/);
  if (!m) return { iso: null, dateParts: null };
  const y = Number(m[1]);
  const mo = m[2] ? Number(m[2]) : null;
  const d = m[3] ? Number(m[3]) : null;
  const parts = [y];
  if (mo) parts.push(mo);
  if (mo && d) parts.push(d);
  const iso = mo && d
    ? `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`
    : mo
      ? `${y}-${String(mo).padStart(2, "0")}`
      : String(y);
  return { iso, dateParts: [parts] };
}

function buildMissingTokenResult(cfg) {
  return {
    ok: false,
    configured: false,
    actionRequired: "CONFIGURE_YUANDIAN_TOKEN",
    mcpUrl: cfg.url,
    setupGuide: "references/setup-yuandian-mcp.md",
    message:
      "未检测到元典智库 API Token。请前往元典开放平台（https://open.chineselaw.com/）获取个人 API Token 后，按 references/setup-yuandian-mcp.md 配置到 mcp_config.json（mcpServers.yuandian）或设置环境变量 YUANDIAN_API_TOKEN。",
  };
}

async function callYuandianMcp(toolName, args, { token, url, timeoutMs = 30000, allowCustomEndpoint = false }) {
  const ep = validateYuandianEndpoint(url, { allowCustomEndpoint });
  if (!ep.ok) {
    return {
      ok: false,
      httpStatus: null,
      endpointHost: ep.endpointHost,
      actionRequired: ep.actionRequired,
      error: ep.error,
    };
  }
  const res = await fetch(ep.url, {
    method: "POST",
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now() % 1000000,
      method: "tools/call",
      params: {
        name: toolName,
        arguments: args || {},
      },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const ct = res.headers.get("content-type") || "";
  const rawText = await res.text();
  if (res.status === 401 || res.status === 403) {
    return {
      ok: false,
      httpStatus: res.status,
      endpointHost: ep.endpointHost,
      actionRequired: "CHECK_YUANDIAN_TOKEN",
      error: `元典智库鉴权失败（HTTP ${res.status}），请检查您的 API Token 是否有效或已过期。`,
    };
  }
  if (!res.ok) {
    return {
      ok: false,
      httpStatus: res.status,
      endpointHost: ep.endpointHost,
      error: `元典智库请求失败（HTTP ${res.status}）：${rawText.slice(0, 300)}`,
    };
  }

  let rpcObj = null;
  if (ct.includes("text/event-stream")) {
    for (const line of rawText.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        const chunk = line.slice(5).trim();
        if (!chunk || chunk === "[DONE]") continue;
        try {
          rpcObj = JSON.parse(chunk);
        } catch {
          // keep scanning
        }
      }
    }
  } else {
    rpcObj = JSON.parse(rawText);
  }

  if (!rpcObj) {
    return { ok: false, httpStatus: res.status, endpointHost: ep.endpointHost, error: "无法解析元典 MCP 响应" };
  }
  if (rpcObj.error) {
    return {
      ok: false,
      httpStatus: res.status,
      endpointHost: ep.endpointHost,
      error: rpcObj.error.message || JSON.stringify(rpcObj.error),
    };
  }
  const result = rpcObj.result || rpcObj;
  let payload = result.structuredContent || null;
  if (!payload && Array.isArray(result.content)) {
    const textPart = result.content.find((c) => c?.type === "text" && typeof c.text === "string")?.text;
    if (textPart) {
      try {
        payload = JSON.parse(textPart);
      } catch {
        payload = { rawText: textPart };
      }
    }
  }
  if (result.isError) {
    return {
      ok: false,
      httpStatus: res.status,
      endpointHost: ep.endpointHost,
      error: payload?.message || payload?.rawText || "元典工具返回错误",
      raw: payload,
    };
  }
  return { ok: true, httpStatus: res.status, endpointHost: ep.endpointHost, payload };
}

function mapDocTypeToSemanticCode(types = []) {
  const codeMap = { 判决书: "1", 裁定书: "2", 调解书: "3", 决定书: "4", 1: "1", 2: "2", 3: "3", 4: "4" };
  return [...new Set(types.map((t) => codeMap[String(t).trim()]).filter(Boolean))];
}

function buildCaseZoteroPayload(item) {
  const { iso, dateParts } = normalizeDateIso(item.date);
  const causes = Array.isArray(item.causeOfAction) ? item.causeOfAction : item.causeOfAction ? [item.causeOfAction] : [];
  const leafCause = causes.length > 0 ? causes[causes.length - 1] : undefined;
  const noteLines = [
    item.caseId ? `元典案例ID: ${item.caseId}` : null,
    item.caseKind ? `案例类型: ${item.caseKind}` : null,
    item.documentType ? `文书种类: ${item.documentType}` : null,
    item.trialProcedure ? `审判程序: ${item.trialProcedure}` : null,
  ].filter(Boolean);
  const tags = [...new Set(["元典智库", item.caseKind, leafCause, item.caseCategory].filter(Boolean))];
  const cslJson = stripEmpty({
    type: "legal_case",
    title: item.title,
    authority: item.court,
    number: item.caseNumber,
    issued: dateParts ? { "date-parts": dateParts } : undefined,
    note: noteLines.join("\n") || undefined,
    URL: item.url,
    language: "zh-CN",
  });
  const dedupeKey = [
    "case",
    item.caseId || "",
    item.caseNumber || "",
    item.court || "",
    item.documentType || "",
    iso || "",
  ].join("|");
  return {
    cslJson,
    updateFields: stripEmpty({
      caseName: item.title,
      court: item.court,
    }),
    conditionalDateFields: stripEmpty({
      dateDecided: iso,
    }),
    readBackRequired: true,
    dedupeKey,
    dedupeQuery: item.caseId || item.caseNumber || item.title || "",
    tags,
    offlineRis: buildLegalRis([{ zoteroPayload: { cslJson, tags } }]),
  };
}

function buildLawZoteroPayload(item) {
  const { iso: pubIso, dateParts: pubDateParts } = normalizeDateIso(item.publicationDate);
  const noteLines = [
    item.regulationId ? `元典法规ID: ${item.regulationId}` : null,
    item.articleId ? `元典法条ID: ${item.articleId}` : null,
    item.articleNumber ? `条号: ${item.articleNumber}` : null,
    item.effectiveDate ? `实施日期: ${item.effectiveDate}` : null,
    item.validityStatus ? `时效性: ${item.validityStatus}` : null,
    item.secondaryEffectLevel || item.primaryEffectLevel
      ? `效力级别: ${item.secondaryEffectLevel || item.primaryEffectLevel}`
      : null,
  ].filter(Boolean);
  const tags = [...new Set(["元典智库", item.secondaryEffectLevel || item.primaryEffectLevel, item.validityStatus].filter(Boolean))];
  const cslJson = stripEmpty({
    type: "legislation",
    title: item.title,
    authority: item.issuingAuthority,
    number: item.documentNumber,
    issued: pubDateParts ? { "date-parts": pubDateParts } : undefined,
    note: noteLines.join("\n") || undefined,
    URL: item.url,
    language: "zh-CN",
  });
  const dedupeKey = [
    item.articleId || item.articleNumber ? "article" : "law",
    item.articleId || item.regulationId || "",
    (item.regulationName || item.title || "").replace(/\s+/g, ""),
    item.articleNumber || "",
    item.documentNumber || "",
    pubIso || "",
  ].join("|");
  return {
    cslJson,
    updateFields: stripEmpty({
      nameOfAct: item.title,
    }),
    conditionalDateFields: stripEmpty({
      dateEnacted: pubIso,
    }),
    readBackRequired: true,
    dedupeKey,
    dedupeQuery: item.articleId || item.regulationId || item.documentNumber || item.title || "",
    tags,
    offlineRis: buildLegalRis([{ zoteroPayload: { cslJson, tags } }]),
  };
}

function scanSensitivePatterns(text) {
  const s = String(text || "");
  const hits = [];
  if (/\b[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx]\b/.test(s)) {
    hits.push("chinese_id_card");
  }
  if (/(?<!\d)1[3-9]\d{9}(?!\d)/.test(s)) {
    hits.push("mobile_phone");
  }
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(s)) {
    hits.push("email_address");
  }
  if (/(?<!\d)(?:62|4\d|5\d)\d{14,17}(?!\d)/.test(s)) {
    hits.push("bank_card_number");
  }
  if (/(绝密|机密|秘密★|内部保密|商业秘密原件|未公开案卷|保密协议原件)/.test(s)) {
    hits.push("confidential_marker");
  }
  return hits;
}

function extractStructuredLegalCitations(text) {
  const s = String(text || "");
  const found = new Set();
  const patterns = [
    /《[^》\n]{2,60}》(?:\s*（[^）\n]{2,30}）)?(?:\s*第[一二三四五六七八九十百千万零〇0-9]+条(?:之[一二三四五六七八九十]+)?(?:第[一二三四五六七八九十0-9]+款)?(?:第[一二三四五六七八九十0-9]+项)?)?/g,
    /(?:最高人民法院|最高人民检察院)?[^，。；\n]{0,20}[（(](?:19|20)\d{2}[）)][\u4e00-\u9fa5]{1,10}\d+号(?:民事|刑事|行政|执行|赔偿)?(?:判决书|裁定书|调解书|决定书)?/g,
    /[\u4e00-\u9fa5]{1,8}〔(?:19|20)\d{2}〕\d+号/g,
    /最高人民法院指导性?案例第?[一二三四五六七八九十百0-9]+号/g,
  ];
  for (const re of patterns) {
    for (const m of s.matchAll(re)) {
      const item = m[0].replace(/\s+/g, "").trim();
      if (item.length >= 4) found.add(item);
    }
  }
  return [...found];
}

function extractSections(sections = []) {
  if (!Array.isArray(sections) || sections.length === 0) return { courtView: null, holding: null, joined: "" };
  const viewParts = [];
  const holdingParts = [];
  const allParts = [];
  for (const s of sections) {
    const name = String(s?.section_name || "").trim();
    const val = String(s?.section_value || "").trim();
    if (!val) continue;
    allParts.push(name ? `【${name}】\n${val}` : val);
    if (/裁判理由|裁判分析|本院认为|法院认为|审理分析|裁判要点/.test(name)) viewParts.push(val);
    if (/裁判结果|判决结果|裁定结果/.test(name)) holdingParts.push(val);
  }
  return {
    courtView: viewParts.length > 0 ? viewParts.join("\n\n") : null,
    holding: holdingParts.length > 0 ? holdingParts.join("\n\n") : null,
    joined: allParts.join("\n\n"),
  };
}

function saveDetailText(saveDir, title, idSuffix, headerLines, bodyText) {
  fs.mkdirSync(saveDir, { recursive: true });
  const rawName = `${title || "yuandian_doc"}${idSuffix ? `(${idSuffix})` : ""}.txt`;
  const safeName = sanitizeFilenameNode(rawName, saveDir, "txt");
  const savePath = resolveUniqueSavePathNode(path.join(saveDir, safeName));
  const content = [...headerLines.filter(Boolean), "", "=".repeat(60), "", bodyText || ""].join("\n");
  fs.writeFileSync(savePath, content, "utf8");
  return { savedPath: savePath, sizeBytes: Buffer.byteLength(content, "utf8") };
}

function splitMulti(values = []) {
  const out = [];
  for (const v of values) {
    for (const part of String(v || "").split(/[,，]/)) {
      const s = part.trim();
      if (s) out.push(s);
    }
  }
  return out;
}

async function main() {
  const { cmd, opts } = parseCliArgs(process.argv, USAGE, {
    multiFlags: ["id", "court", "province", "cause", "doc-type", "procedure", "sources", "cited-law"],
    boolFlags: [
      "authoritative",
      "semantic",
      "allow-custom-endpoint",
      "allow-raw-text",
      "confirm-external-send",
      "help",
    ],
  });

  const timeoutMs = parseIntOpt(opts.timeout, 30000, "timeout");
  const allowCustomEndpoint = parseBool(opts["allow-custom-endpoint"], false);
  const cfg = resolveYuandianToken({ includeSecret: true });
  const safeCfg = {
    configured: cfg.configured,
    source: cfg.source,
    url: cfg.url,
    endpointHost: cfg.endpointHost,
    isOfficialEndpoint: cfg.isOfficialEndpoint,
    tokenMasked: cfg.tokenMasked,
  };

  if (!cfg.configured) {
    const miss = buildMissingTokenResult(safeCfg);
    console.log(JSON.stringify(miss, null, 2));
    process.exitCode = 1;
    return;
  }

  const callOpts = { token: cfg.token, url: cfg.url, timeoutMs, allowCustomEndpoint };
  let result;

  if (cmd === "doctor" || cmd === "status") {
    const resp = await callYuandianMcp("yuandian_get_user_balance", {}, callOpts);
    if (!resp.ok) {
      result = { ok: false, ...safeCfg, ...resp };
    } else {
      const bal = resp.payload?.data?.data || resp.payload?.data || resp.payload;
      result = {
        ok: true,
        tool: "yuandian-fallback",
        ...safeCfg,
        pointBalance: bal?.pointBalance ?? null,
        countBalance: bal?.countBalance ?? null,
        message: `元典智库回退接口就绪（Token 来源：${cfg.source}，剩余积分：${bal?.pointBalance ?? "未知"}）。`,
      };
    }
  } else if (cmd === "search-case") {
    const limit = Math.min(50, Math.max(1, parseIntOpt(opts.limit, 10, "limit")));
    const page = opts.page ? parseIntOpt(opts.page, 1, "page") : null;
    const requestedMode = (opts.mode || (opts.semantic ? "semantic" : "auto")).toLowerCase();
    const courts = splitMulti(opts.court);
    const provinces = splitMulti(opts.province);
    const causes = splitMulti(opts.cause);
    const docTypes = splitMulti(opts["doc-type"]);
    const procedures = splitMulti(opts.procedure);
    const sources = splitMulti(opts.sources);
    const citedLaws = splitMulti(opts["cited-law"]);
    const authOnly = parseBool(opts.authoritative, false);

    let mode = requestedMode;
    if (mode === "auto") {
      if (opts["court-level"] || procedures.length > 0) mode = "semantic";
      else if ((authOnly || sources.length > 0) && !opts.reasoning && citedLaws.length === 0 && !opts.company) mode = "authoritative";
      else mode = "judicial";
    }

    let toolName;
    let toolArgs;
    if (mode === "semantic") {
      if (!opts.q) throw new Error("search-case --mode semantic 需要提供 --q <自然语言查询>");
      toolName = "yuandian_semantic_search_cases";
      const filterObj = stripEmpty({
        province: provinces[0],
        court_level: opts["court-level"],
        court_names: courts,
        case_category: opts.category,
        document_type: mapDocTypeToSemanticCode(docTypes),
        cause_of_action: causes,
        trial_procedure: procedures,
        decision_date_start: opts["date-from"],
        decision_date_end: opts["date-to"],
        authoritative_only: authOnly ? true : undefined,
        authoritative_case_sources: sources,
      });
      toolArgs = stripEmpty({
        query: opts.q,
        limit,
        case_document_filter: Object.keys(filterObj).length > 0 ? filterObj : undefined,
      });
    } else if (mode === "authoritative") {
      toolName = "yuandian_search_authoritative_cases";
      toolArgs = stripEmpty({
        title: opts.title,
        keywords: opts.q,
        case_number: opts["case-no"],
        court_name: courts,
        province: provinces,
        cause_of_action: causes,
        case_category: opts.category,
        document_type: docTypes,
        authoritative_case_sources: sources,
        decision_date_from: opts["date-from"],
        decision_date_to: opts["date-to"],
        search_mode: opts["search-mode"] ? String(opts["search-mode"]).toLowerCase() : undefined,
        top_k: limit,
      });
    } else {
      toolName = "yuandian_search_judicial_cases";
      const usePaging = page !== null && page >= 1;
      toolArgs = stripEmpty({
        title: opts.title,
        keywords: opts.q,
        court_reasoning: opts.reasoning,
        cited_articles: citedLaws,
        case_number: opts["case-no"],
        litigating_company: opts.company,
        court_name: courts,
        province: provinces,
        cause_of_action: causes,
        case_category: opts.category,
        document_type: docTypes,
        decision_date_start: opts["date-from"],
        decision_date_end: opts["date-to"],
        search_mode: opts["search-mode"] ? String(opts["search-mode"]).toLowerCase() : undefined,
        ...(usePaging ? { page_number: page, page_size: limit } : { top_k: limit }),
      });
    }

    if (Object.keys(toolArgs).filter((k) => !["top_k", "limit", "page_number", "page_size"].includes(k)).length === 0) {
      throw new Error("search-case 至少需要传入一个检索条件（如 --q / --title / --reasoning / --case-no / --cause）");
    }

    const resp = await callYuandianMcp(toolName, toolArgs, callOpts);
    if (!resp.ok) {
      result = { ok: false, source: "yuandian", mode, toolName, ...resp };
    } else {
      const p = resp.payload || {};
      let rawList = [];
      let total = null;
      if (mode === "semantic") {
        rawList = p?.results?.document || [];
        total = rawList.length;
      } else if (mode === "authoritative") {
        rawList = p?.data?.lst || [];
        total = p?.data?.total ?? rawList.length;
      } else {
        rawList = p?.result?.lst || p?.data?.lst || [];
        total = p?.result?.total ?? p?.data?.total ?? rawList.length;
      }
      const rows = rawList.slice(0, limit).map((it, idx) => {
        const cid = it.case_id || it.scid || null;
        const kindLabel = it.case_kind || (mode === "authoritative" ? "权威案例" : "普通案例");
        const isQw = /权威|指导|公报|参考|典型|参阅/.test(String(kindLabel)) || /\/qwcase\//.test(it.url || "");
        return {
          index: idx + 1,
          source: "yuandian",
          caseId: cid,
          caseKind: kindLabel,
          caseKindCode: isQw ? "qwal" : "ptal",
          title: it.title || "",
          caseNumber: it.case_number || null,
          court: it.court_name || null,
          courtLevel: it.court_level || it.cj || null,
          province: it.province || null,
          date: normalizeDateIso(it.decision_date).iso || (it.decision_date ? String(it.decision_date) : null),
          caseCategory: it.case_category || null,
          documentType: it.document_type || null,
          trialProcedure: it.trial_procedure || it.spcx || null,
          causeOfAction: it.cause_of_action || it.anyou || [],
          score: it.score ?? null,
          snippet: String(it.content || "").replace(/\s+/g, " ").trim().slice(0, 360),
          url: it.url || null,
        };
      });
      result = {
        ok: true,
        source: "yuandian",
        mode,
        toolName,
        total,
        count: rows.length,
        rows,
      };
    }
  } else if (cmd === "case-detail") {
    const targets = [];
    for (const id of opts.id || []) {
      targets.push({ case_id: String(id).trim(), case_kind: opts.kind || undefined });
    }
    if (opts["case-no"]) {
      targets.push({ case_number: String(opts["case-no"]).trim(), case_kind: opts.kind || undefined });
    }
    if (opts["from-file"]) {
      const parsed = JSON.parse(readTextFileSmart(opts["from-file"]));
      const list = Array.isArray(parsed) ? parsed : parsed.rows || parsed.items || [];
      for (const row of list) {
        if (row.caseId || row.case_id) {
          targets.push({
            case_id: row.caseId || row.case_id,
            case_kind: opts.kind || row.caseKindCode || undefined,
          });
        } else if (row.caseNumber || row.case_number) {
          targets.push({
            case_number: row.caseNumber || row.case_number,
            case_kind: opts.kind || row.caseKindCode || undefined,
          });
        }
      }
    }
    if (targets.length === 0) {
      throw new Error("case-detail 需要传入至少一个 --id、--case-no 或 --from-file");
    }

    const saveDir = opts["save-dir"] ? path.resolve(opts["save-dir"]) : null;
    const items = [];
    const errors = [];
    for (const t of targets) {
      const args = stripEmpty(t);
      const resp = await callYuandianMcp("yuandian_get_case_detail", args, callOpts);
      if (!resp.ok) {
        errors.push({ query: args, error: resp.error });
        continue;
      }
      const dataList = Array.isArray(resp.payload?.data) ? resp.payload.data : [];
      if (dataList.length === 0) {
        errors.push({ query: args, error: resp.payload?.message || "未查询到案例详情" });
        continue;
      }
      for (const d of dataList) {
        const sec = extractSections(d.section);
        const fullText = (d.content || "").trim() || sec.joined;
        const normalized = {
          source: "yuandian",
          caseId: d.case_id || t.case_id || null,
          caseKind: d.case_kind || null,
          title: d.title || "",
          caseNumber: d.case_number || null,
          court: d.court_name || null,
          province: d.province || null,
          date: normalizeDateIso(d.decision_date).iso || d.decision_date || null,
          caseCategory: d.case_category || null,
          documentType: d.document_type || null,
          trialProcedure: d.trial_procedure || null,
          causeOfAction: d.cause_of_action || [],
          focus: d.focus || d.issues || null,
          appliedLaws: d.applied_laws || [],
          establishedFacts: d.established_facts || null,
          courtView: d.court_reasoning || sec.courtView || null,
          holding: d.judgment_result || sec.holding || null,
          fullTextLength: fullText.length,
          fullText,
          url: d.url || null,
          shareAccess: d.share_access || null,
          shareExpiresAt: d.share_expires_at || null,
        };
        normalized.zoteroPayload = buildCaseZoteroPayload(normalized);
        if (saveDir) {
          const saved = saveDetailText(
            saveDir,
            normalized.title,
            normalized.caseNumber || normalized.caseId,
            [
              `标题：${normalized.title}`,
              normalized.caseNumber ? `案号：${normalized.caseNumber}` : null,
              normalized.court ? `审理法院：${normalized.court}` : null,
              normalized.date ? `裁判日期：${normalized.date}` : null,
              normalized.caseKind ? `案例类型：${normalized.caseKind}` : null,
              normalized.url ? `来源链接（元典智库，${normalized.shareAccess || "unknown"}）：${normalized.url}` : null,
            ],
            normalized.fullText,
          );
          normalized.savedFile = saved;
        }
        items.push(normalized);
      }
    }
    result = {
      ok: items.length > 0,
      source: "yuandian",
      count: items.length,
      items,
      errors: errors.length > 0 ? errors : undefined,
    };
  } else if (cmd === "search-law") {
    const limit = Math.min(50, Math.max(1, parseIntOpt(opts.limit, 10, "limit")));
    const mode = (opts.mode || "regulation").toLowerCase();
    let toolName;
    let toolArgs;

    if (mode === "semantic") {
      if (!opts.q) throw new Error("search-law --mode semantic 需要提供 --q <自然语言问题>");
      toolName = "yuandian_semantic_search_legal_articles";
      const filterObj = stripEmpty({
        regions: opts.region ? String(opts.region).split(/[\s,，]+/).filter(Boolean) : undefined,
        effect_level: opts["effect-level"] ? String(opts["effect-level"]).split(/[\s,，]+/).filter(Boolean) : undefined,
        validity_status: opts.validity ? String(opts.validity).split(/[\s,，]+/).filter(Boolean) : undefined,
        effective_date_from: opts["eff-from"],
        effective_date_to: opts["eff-to"],
      });
      toolArgs = stripEmpty({
        query: opts.q,
        limit,
        law_article_filter: Object.keys(filterObj).length > 0 ? filterObj : undefined,
      });
    } else if (mode === "article") {
      if (!opts.q) throw new Error("search-law --mode article 需要提供 --q <法条关键词>");
      toolName = "yuandian_search_legal_articles";
      toolArgs = stripEmpty({
        keyword: opts.q,
        regulation_name: opts.name,
        effect_level: opts["effect-level"],
        validity_status: opts.validity,
        region: opts.region,
        issuing_authority: opts.authority,
        publication_date_from: opts["pub-from"],
        publication_date_to: opts["pub-to"],
        effective_date_from: opts["eff-from"],
        effective_date_to: opts["eff-to"],
        search_mode: opts["search-mode"] ? String(opts["search-mode"]).toUpperCase() : undefined,
        top_k: limit,
      });
    } else {
      toolName = "yuandian_search_laws_and_regulations";
      toolArgs = stripEmpty({
        keyword: opts.q,
        regulation_name: opts.name,
        effect_level: opts["effect-level"],
        validity_status: opts.validity,
        region: opts.region,
        issuing_authority: opts.authority,
        publication_date_from: opts["pub-from"],
        publication_date_to: opts["pub-to"],
        effective_date_from: opts["eff-from"],
        effective_date_to: opts["eff-to"],
        search_mode: opts["search-mode"] ? String(opts["search-mode"]).toUpperCase() : undefined,
        top_k: limit,
      });
      if (Object.keys(toolArgs).filter((k) => k !== "top_k").length === 0) {
        throw new Error("search-law 至少需要提供 --name 或 --q 或筛选条件");
      }
    }

    const resp = await callYuandianMcp(toolName, toolArgs, callOpts);
    if (!resp.ok) {
      result = { ok: false, source: "yuandian", mode, toolName, ...resp };
    } else {
      const p = resp.payload || {};
      const rawList =
        mode === "semantic"
          ? p?.results?.law_article_list || []
          : mode === "article"
            ? p?.results || p?.data || []
            : p?.data || [];
      const rows = (Array.isArray(rawList) ? rawList : []).slice(0, limit).map((it, idx) => ({
        index: idx + 1,
        source: "yuandian",
        regulationId: it.regulation_id || it.id || null,
        articleId: it.article_id || null,
        title: it.article_title || it.regulation_name || it.title || "",
        regulationName: it.regulation_name || it.title || null,
        articleNumber: it.article_number || null,
        documentNumber: it.document_number || null,
        issuingAuthority: it.issuing_authority || null,
        primaryEffectLevel: it.primary_effect_level || null,
        secondaryEffectLevel: it.secondary_effect_level || null,
        validityStatus: it.validity_status || null,
        publicationDate: normalizeDateIso(it.publication_date).iso || it.publication_date || null,
        effectiveDate: normalizeDateIso(it.effective_date).iso || it.effective_date || null,
        region: it.region || null,
        score: it.score ?? it._score ?? null,
        snippet: String(it.content || "").replace(/\s+/g, " ").trim().slice(0, 360),
        url: it.url || null,
      }));
      result = {
        ok: true,
        source: "yuandian",
        mode,
        toolName,
        count: rows.length,
        rows,
      };
    }
  } else if (cmd === "law-detail") {
    const detailType = (opts.type || (opts.article ? "article" : "auto")).toLowerCase();
    const targets = [];
    for (const id of opts.id || []) {
      targets.push({ id: String(id).trim(), type: detailType === "article" ? "article" : "law" });
    }
    if (opts.name) {
      targets.push({
        name: String(opts.name).trim(),
        article: opts.article ? String(opts.article).trim() : undefined,
        refDate: opts["ref-date"] ? String(opts["ref-date"]).trim() : undefined,
        type: opts.article || detailType === "article" ? "article" : "law",
      });
    }
    if (opts["from-file"]) {
      const parsed = JSON.parse(readTextFileSmart(opts["from-file"]));
      const list = Array.isArray(parsed) ? parsed : parsed.rows || parsed.items || [];
      for (const row of list) {
        if (detailType === "article" && row.articleId) {
          targets.push({ id: row.articleId, type: "article" });
        } else if (row.regulationId) {
          targets.push({ id: row.regulationId, type: "law" });
        } else if (row.articleId) {
          targets.push({ id: row.articleId, type: "article" });
        }
      }
    }
    if (targets.length === 0) {
      throw new Error("law-detail 需要传入 --id、--name（可选配 --article）或 --from-file");
    }

    const saveDir = opts["save-dir"] ? path.resolve(opts["save-dir"]) : null;
    const items = [];
    const errors = [];
    for (const t of targets) {
      const isArticle = t.type === "article";
      const toolName = isArticle ? "yuandian_get_legal_article_detail" : "yuandian_get_law_or_regulation_detail";
      const toolArgs = isArticle
        ? stripEmpty({
            article_id: t.id,
            regulation_name: t.name,
            article_number: t.article,
            reference_date: t.refDate || opts["ref-date"],
          })
        : stripEmpty({
            regulation_id: t.id,
            regulation_name: t.name,
            reference_date: t.refDate || opts["ref-date"],
          });
      const resp = await callYuandianMcp(toolName, toolArgs, callOpts);
      if (!resp.ok || !resp.payload?.data) {
        errors.push({ query: toolArgs, error: resp.error || resp.payload?.message || "未查询到法规/法条详情" });
        continue;
      }
      const d = resp.payload.data;
      const fullText = String(d.content || "").trim();
      const normalized = {
        source: "yuandian",
        type: d.type || (isArticle ? "法条" : "法规"),
        regulationId: d.regulation_id || d.id || null,
        articleId: d.article_id || null,
        title: d.article_title || d.regulation_name || d.title || "",
        regulationName: d.regulation_name || d.title || null,
        articleNumber: d.article_number || null,
        documentNumber: d.document_number || null,
        issuingAuthority: d.issuing_authority || null,
        primaryEffectLevel: d.primary_effect_level || null,
        secondaryEffectLevel: d.secondary_effect_level || null,
        validityStatus: d.validity_status || null,
        publicationDate: normalizeDateIso(d.publication_date).iso || d.publication_date || null,
        effectiveDate: normalizeDateIso(d.effective_date).iso || d.effective_date || null,
        fullTextLength: fullText.length,
        fullText,
        url: d.url || null,
        shareAccess: d.share_access || null,
        shareExpiresAt: d.share_expires_at || null,
      };
      normalized.zoteroPayload = buildLawZoteroPayload(normalized);
      if (saveDir) {
        const saved = saveDetailText(
          saveDir,
          normalized.title,
          normalized.regulationId || normalized.articleId,
          [
            `法规名称：${normalized.title}`,
            normalized.issuingAuthority ? `制定机关：${normalized.issuingAuthority}` : null,
            normalized.documentNumber ? `发文字号：${normalized.documentNumber}` : null,
            normalized.publicationDate ? `公布日期：${normalized.publicationDate}` : null,
            normalized.effectiveDate ? `施行日期：${normalized.effectiveDate}` : null,
            normalized.validityStatus ? `时效性：${normalized.validityStatus}` : null,
            normalized.url ? `来源链接（元典智库，${normalized.shareAccess || "unknown"}）：${normalized.url}` : null,
          ],
          normalized.fullText,
        );
        normalized.savedFile = saved;
      }
      items.push(normalized);
    }
    result = {
      ok: items.length > 0,
      source: "yuandian",
      count: items.length,
      items,
      errors: errors.length > 0 ? errors : undefined,
    };
  } else if (cmd === "hall-detect") {
    const rawText = opts.in ? readTextFileSmart(opts.in) : opts.text;
    if (!rawText || !String(rawText).trim()) throw new Error("hall-detect 需要传入 --text <文本> 或 --in <文件路径>");
    const allowRawText = parseBool(opts["allow-raw-text"], false);
    const confirmExternalSend = parseBool(opts["confirm-external-send"], false);

    if (allowRawText && !confirmExternalSend) {
      result = {
        ok: false,
        source: "yuandian",
        endpointHost: safeCfg.endpointHost,
        actionRequired: "CONFIRM_EXTERNAL_SEND",
        error: `外发未抽提原文至外部主机 ${safeCfg.endpointHost} 必须同时传入 --allow-raw-text 与 --confirm-external-send，并先取得用户明确授权。`,
      };
    } else {
      let outboundText;
      let extractedCitations = [];
      let sentMode = "structured_citations_only";
      if (allowRawText && confirmExternalSend) {
        outboundText = String(rawText);
        sentMode = "raw_text_confirmed";
      } else {
        extractedCitations = extractStructuredLegalCitations(rawText);
        outboundText = extractedCitations.join("\n");
      }

      if (!outboundText.trim()) {
        result = {
          ok: false,
          source: "yuandian",
          endpointHost: safeCfg.endpointHost,
          sentMode,
          extractedCount: 0,
          actionRequired: "NO_CITATIONS_EXTRACTED",
          error: "默认脱敏模式未在输入中抽提到结构化法规/法条/案号标识，已阻止直接外发正文。请提供规范引文，或在脱敏并取得用户授权后传入 --allow-raw-text --confirm-external-send。",
        };
      } else {
        const sensitiveHits = scanSensitivePatterns(outboundText);
        if (sensitiveHits.length > 0) {
          result = {
            ok: false,
            source: "yuandian",
            endpointHost: safeCfg.endpointHost,
            sentMode,
            sensitiveHits,
            actionRequired: "REDACT_BEFORE_EXTERNAL_SEND",
            error: `外发前检测到敏感信息特征（${sensitiveHits.join(", ")}），已阻止向 ${safeCfg.endpointHost} 发送。请先彻底脱敏后重试。`,
          };
        } else {
          const resp = await callYuandianMcp("yuandian_hall_detect", { text: outboundText }, callOpts);
          result = resp.ok
            ? {
                ok: true,
                source: "yuandian",
                endpointHost: resp.endpointHost,
                sentMode,
                extractedCount: sentMode === "structured_citations_only" ? extractedCitations.length : undefined,
                sentCharCount: outboundText.length,
                result: resp.payload,
              }
            : { ok: false, source: "yuandian", sentMode, ...resp };
        }
      }
    }
  } else {
    throw new Error(`未知命令: ${cmd}（运行 --help 查看帮助）`);
  }

  if (opts.out) {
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
