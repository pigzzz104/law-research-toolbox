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
import { fileURLToPath } from "node:url";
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
  --validity <text>      时效性：默认自动限定 "现行有效"，传 --all-validity 可查历史/全部版本
  --all-validity         不限定默认现行有效，检索全部时效状态（用于历史版本核验）
  --region <text>        地域（如 "中央"、"上海"）
  --authority <text>     发布部门（如 "最高人民法院"）
  --pub-from / --pub-to <yyyy-MM-dd>  发布日期范围
  --eff-from / --eff-to <yyyy-MM-dd>  实施日期范围
  --search-mode <AND|OR> 关键词拼接模式（默认 AND）
  --limit <N>            返回条数上限（默认 10）

law-detail 选项:
  --id <id>              法规 ID 或法条 ID，可重复传入（裸 --id 需明确传 --type law 或 --type article）
  --name <法规全称>      按法规名称查询（配合 --article 可定位具体法条）
  --article <条号>       具体条号（如 "第五百六十三条" 或 "563"）
  --type <auto|law|article> 详情类型（默认 auto，从 --from-file 继承 recordType）
  --ref-date <yyyy-MM-dd>   历史有效版本参考日期
  --from-file <path>     从 search-law 导出的 JSON 批量读取 ID
  --allow-partial        上游 JSON 不完整时显式授权继续部分处理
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

function isBizSuccessCode(val) {
  if (val === undefined || val === null || val === "") return true;
  if (val === 0 || val === 200 || val === true) return true;
  const s = String(val).trim().toLowerCase();
  return ["0", "200", "ok", "success", "true"].includes(s);
}

function checkBizFailureInLayer(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  if (obj.success === false || obj.ok === false) {
    return {
      bizCode: obj.code ?? obj.errcode ?? obj.status ?? "FALSE",
      error: obj.message || obj.msg || obj.error || "元典工具返回业务失败",
    };
  }
  for (const key of ["errcode", "code", "status"]) {
    if (key in obj && !isBizSuccessCode(obj[key])) {
      return {
        bizCode: obj[key],
        error: obj.message || obj.msg || obj.error || `元典业务错误 (${key}=${obj[key]})`,
      };
    }
  }
  if (typeof obj.error === "string" && obj.error.trim()) {
    return { bizCode: obj.code ?? "ERROR", error: obj.error.trim() };
  }
  return null;
}

export function validateYuandianToolResponse(toolName, payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { ok: false, errorType: "SCHEMA_MISMATCH", error: `工具 ${toolName} 响应不是对象` };
  }
  const topFail = checkBizFailureInLayer(payload);
  if (topFail) return { ok: false, errorType: "BUSINESS_ERROR", ...topFail };
  if (payload.data && typeof payload.data === "object" && !Array.isArray(payload.data)) {
    const innerDataFail = checkBizFailureInLayer(payload.data);
    if (innerDataFail) return { ok: false, errorType: "BUSINESS_ERROR", ...innerDataFail };
  }
  if (payload.result && typeof payload.result === "object" && !Array.isArray(payload.result)) {
    const innerResFail = checkBizFailureInLayer(payload.result);
    if (innerResFail) return { ok: false, errorType: "BUSINESS_ERROR", ...innerResFail };
  }

  switch (toolName) {
    case "yuandian_get_user_balance": {
      const bal = payload.data?.data ?? payload.data ?? payload;
      const hasPoints = bal && (typeof bal.pointBalance === "number" || typeof bal.countBalance === "number" || /^\d+(\.\d+)?$/.test(String(bal.pointBalance ?? "")));
      if (!hasPoints) {
        return { ok: false, errorType: "SCHEMA_MISMATCH", error: "余额接口缺少 pointBalance/countBalance 字段" };
      }
      return { ok: true, data: bal };
    }
    case "yuandian_semantic_search_cases": {
      if (!Array.isArray(payload?.results?.document)) {
        return { ok: false, errorType: "SCHEMA_MISMATCH", error: "语义案例检索响应缺少 results.document 数组" };
      }
      return { ok: true, list: payload.results.document, total: null };
    }
    case "yuandian_search_authoritative_cases": {
      if (!Array.isArray(payload?.data?.lst)) {
        return { ok: false, errorType: "SCHEMA_MISMATCH", error: "权威案例检索响应缺少 data.lst 数组" };
      }
      const total = Number.isFinite(Number(payload.data.total)) ? Number(payload.data.total) : null;
      return { ok: true, list: payload.data.lst, total };
    }
    case "yuandian_search_judicial_cases": {
      const container = Array.isArray(payload?.result?.lst)
        ? payload.result
        : Array.isArray(payload?.data?.lst)
          ? payload.data
          : null;
      if (!container) {
        return { ok: false, errorType: "SCHEMA_MISMATCH", error: "普通案例检索响应缺少 result.lst 或 data.lst 数组" };
      }
      const total = Number.isFinite(Number(container.total)) ? Number(container.total) : null;
      return { ok: true, list: container.lst, total };
    }
    case "yuandian_get_case_detail": {
      if (!Array.isArray(payload?.data)) {
        return { ok: false, errorType: "SCHEMA_MISMATCH", error: "案例详情响应缺少 data 数组" };
      }
      return { ok: true, list: payload.data };
    }
    case "yuandian_semantic_search_legal_articles": {
      if (!Array.isArray(payload?.results?.law_article_list)) {
        return { ok: false, errorType: "SCHEMA_MISMATCH", error: "法条语义检索响应缺少 results.law_article_list 数组" };
      }
      return { ok: true, list: payload.results.law_article_list, total: null };
    }
    case "yuandian_search_legal_articles": {
      const list = Array.isArray(payload?.results) ? payload.results : Array.isArray(payload?.data) ? payload.data : null;
      if (!list) {
        return { ok: false, errorType: "SCHEMA_MISMATCH", error: "法条关键词检索响应缺少 results/data 数组" };
      }
      const total = Number.isFinite(Number(payload.total)) ? Number(payload.total) : null;
      return { ok: true, list, total };
    }
    case "yuandian_search_laws_and_regulations": {
      if (!Array.isArray(payload?.data)) {
        return { ok: false, errorType: "SCHEMA_MISMATCH", error: "法规列表检索响应缺少 data 数组" };
      }
      const total = Number.isFinite(Number(payload.total)) ? Number(payload.total) : null;
      return { ok: true, list: payload.data, total };
    }
    case "yuandian_get_law_or_regulation_detail":
    case "yuandian_get_legal_article_detail": {
      if (!payload?.data || typeof payload.data !== "object" || Array.isArray(payload.data)) {
        return { ok: false, errorType: "SCHEMA_MISMATCH", error: "法规/法条详情响应缺少 data 对象" };
      }
      return { ok: true, data: payload.data };
    }
    case "yuandian_hall_detect": {
      if (typeof payload.rawText === "string") {
        return { ok: false, errorType: "SCHEMA_MISMATCH", error: `核验接口返回不可解析纯文本: ${payload.rawText.slice(0, 120)}` };
      }
      const keys = Object.keys(payload);
      if (keys.length === 0) {
        return { ok: false, errorType: "SCHEMA_MISMATCH", error: "核验接口返回空对象" };
      }
      const hasKnownField = ["data", "results", "result", "items", "citations", "issues", "detections", "hallucinations", "verified", "summary"].some((k) => k in payload);
      if (!hasKnownField) {
        return { ok: false, errorType: "SCHEMA_MISMATCH", error: "核验接口响应缺少可识别的结果字段" };
      }
      return { ok: true, data: payload };
    }
    default:
      return { ok: true, data: payload };
  }
}

function mapDocTypeToSemanticCode(types = []) {
  const codeMap = { 判决书: "1", 裁定书: "2", 调解书: "3", 决定书: "4", 1: "1", 2: "2", 3: "3", 4: "4" };
  const mapped = [];
  for (const raw of types) {
    const t = String(raw).trim();
    if (!t) continue;
    const code = codeMap[t];
    if (!code) {
      throw new Error(`semantic 模式不支持的 --doc-type 文书种类: "${t}"（仅支持 判决书|裁定书|调解书|决定书）`);
    }
    if (!mapped.includes(code)) mapped.push(code);
  }
  return mapped;
}

export function resolveCaseSearchPlan(opts) {
  const limit = Math.min(50, Math.max(1, parseIntOpt(opts.limit, 10, "limit")));
  const page = opts.page ? parseIntOpt(opts.page, 1, "page") : null;
  const requestedMode = (opts.mode || (opts.semantic ? "semantic" : "auto")).toLowerCase();
  if (!["auto", "authoritative", "judicial", "semantic"].includes(requestedMode)) {
    throw new Error(`不支持的 search-case --mode: "${requestedMode}"（支持 auto|authoritative|judicial|semantic）`);
  }

  const courts = splitMulti(opts.court);
  const provinces = splitMulti(opts.province);
  const causes = splitMulti(opts.cause);
  const docTypes = splitMulti(opts["doc-type"]);
  const procedures = splitMulti(opts.procedure);
  const sources = splitMulti(opts.sources);
  const citedLaws = splitMulti(opts["cited-law"]);
  const authOnly = parseBool(opts.authoritative, false);

  const presentParams = [];
  if (opts.q) presentParams.push("q");
  if (opts.title) presentParams.push("title");
  if (opts.reasoning) presentParams.push("reasoning");
  if (citedLaws.length > 0) presentParams.push("cited-law");
  if (opts["case-no"]) presentParams.push("case-no");
  if (opts.company) presentParams.push("company");
  if (courts.length > 0) presentParams.push("court");
  if (opts["court-level"]) presentParams.push("court-level");
  if (provinces.length > 0) presentParams.push("province");
  if (provinces.length > 1) presentParams.push("multi-province");
  if (causes.length > 0) presentParams.push("cause");
  if (opts.category) presentParams.push("category");
  if (docTypes.length > 0) presentParams.push("doc-type");
  if (procedures.length > 0) presentParams.push("procedure");
  if (authOnly) presentParams.push("authoritative");
  if (sources.length > 0) presentParams.push("sources");
  if (opts["search-mode"]) presentParams.push("search-mode");
  if (opts["date-from"] || opts["date-to"]) presentParams.push("date-range");
  if (page !== null) presentParams.push("page");

  const substantiveParams = presentParams.filter((p) => p !== "page" && p !== "search-mode");
  if (substantiveParams.length === 0) {
    throw new Error("search-case 至少需要传入一个实质检索条件，禁止仅传 --page 或 --search-mode 发起空检索");
  }

  const SUPPORTED = {
    semantic: new Set(["q", "province", "court-level", "court", "category", "doc-type", "cause", "procedure", "date-range", "authoritative", "sources"]),
    authoritative: new Set(["q", "title", "case-no", "court", "province", "multi-province", "cause", "category", "doc-type", "sources", "authoritative", "search-mode", "date-range"]),
    judicial: new Set(["q", "title", "reasoning", "cited-law", "case-no", "company", "court", "province", "multi-province", "cause", "category", "doc-type", "search-mode", "date-range", "page"]),
  };

  const unsupportedFor = (m) => {
    const bad = presentParams.filter((p) => !SUPPORTED[m].has(p));
    if (m === "semantic" && !opts.q) bad.push("missing-q-for-semantic");
    return bad;
  };

  let mode = requestedMode;
  if (mode === "auto") {
    const order =
      opts["court-level"] || procedures.length > 0
        ? ["semantic", "authoritative", "judicial"]
        : authOnly || sources.length > 0
          ? ["authoritative", "semantic", "judicial"]
          : ["judicial", "authoritative", "semantic"];
    const chosen = order.find((m) => unsupportedFor(m).length === 0);
    if (!chosen) {
      const detail = ["authoritative", "judicial", "semantic"]
        .map((m) => `${m} 不支持: ${unsupportedFor(m).join(", ")}`)
        .join("；");
      throw new Error(`当前传入的参数组合无法被任一元典检索模式完整兑现，已拒绝静默丢弃条件（${detail}）。请拆分为独立检索。`);
    }
    mode = chosen;
  } else {
    const bad = unsupportedFor(mode);
    if (bad.length > 0) {
      throw new Error(`search-case --mode ${mode} 不支持以下条件（${bad.join(", ")}），已拒绝静默丢弃参数。请调整 --mode 或拆分检索。`);
    }
  }

  let toolName;
  let toolArgs;
  if (mode === "semantic") {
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

  return { mode, limit, toolName, toolArgs };
}

export function resolveLawSearchPlan(opts) {
  const limit = Math.min(50, Math.max(1, parseIntOpt(opts.limit, 10, "limit")));
  const mode = (opts.mode || "regulation").toLowerCase();
  if (!["regulation", "article", "semantic"].includes(mode)) {
    throw new Error(`不支持的 search-law --mode: "${mode}"（支持 regulation|article|semantic）`);
  }
  const allValidity = parseBool(opts["all-validity"], false);
  if (allValidity && opts.validity) {
    throw new Error("search-law 中 --all-validity 与 --validity 互斥，不能同时传入");
  }
  const requestedValidity = allValidity ? null : (opts.validity ? String(opts.validity).trim() : "现行有效");

  const hasUserCriteria = Boolean(
    opts.q || opts.name || opts["effect-level"] || opts.region || opts.authority || opts["pub-from"] || opts["pub-to"] || opts["eff-from"] || opts["eff-to"],
  );
  if (!hasUserCriteria) {
    throw new Error("search-law 至少需要提供 --name、--q 或实际筛选条件，禁止仅靠时效性参数发起无条件请求");
  }

  if (mode === "semantic") {
    const unsupported = [];
    if (opts.name) unsupported.push("--name");
    if (opts.authority) unsupported.push("--authority");
    if (opts["pub-from"] || opts["pub-to"]) unsupported.push("--pub-from/--pub-to");
    if (opts["search-mode"]) unsupported.push("--search-mode");
    if (unsupported.length > 0) {
      throw new Error(`search-law --mode semantic 不支持参数 ${unsupported.join(", ")}，已拒绝静默丢弃条件。请改用 --mode article 或 --mode regulation。`);
    }
    if (!opts.q) throw new Error("search-law --mode semantic 需要提供 --q <自然语言问题>");
    const filterObj = stripEmpty({
      regions: opts.region ? String(opts.region).split(/[\s,，]+/).filter(Boolean) : undefined,
      effect_level: opts["effect-level"] ? String(opts["effect-level"]).split(/[\s,，]+/).filter(Boolean) : undefined,
      validity_status: requestedValidity ? requestedValidity.split(/[\s,，]+/).filter(Boolean) : undefined,
      effective_date_from: opts["eff-from"],
      effective_date_to: opts["eff-to"],
    });
    return {
      mode,
      limit,
      requestedValidity,
      toolName: "yuandian_semantic_search_legal_articles",
      toolArgs: stripEmpty({
        query: opts.q,
        limit,
        law_article_filter: Object.keys(filterObj).length > 0 ? filterObj : undefined,
      }),
    };
  }

  if (mode === "article" && !opts.q) {
    throw new Error("search-law --mode article 需要提供 --q <法条关键词>");
  }

  const toolName = mode === "article" ? "yuandian_search_legal_articles" : "yuandian_search_laws_and_regulations";
  const toolArgs = stripEmpty({
    keyword: opts.q,
    regulation_name: opts.name,
    effect_level: opts["effect-level"],
    validity_status: requestedValidity || undefined,
    region: opts.region,
    issuing_authority: opts.authority,
    publication_date_from: opts["pub-from"],
    publication_date_to: opts["pub-to"],
    effective_date_from: opts["eff-from"],
    effective_date_to: opts["eff-to"],
    search_mode: opts["search-mode"] ? String(opts["search-mode"]).toUpperCase() : undefined,
    top_k: limit,
  });

  return { mode, limit, requestedValidity, toolName, toolArgs };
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

export function extractStructuredLegalCitations(text) {
  const s = String(text || "");
  const found = new Set();
  const unrecognizedSuspectedCaseNos = new Set();
  const statuteRe = /《(?:中华人民共和国)?[^》\n]{1,48}(?:法典|法|条例|规定|办法|解释|决定|规则|意见|通知|批复|通告|细则|准则|纲要|章程|司法解释|修正案)(?:（[^）\n]{1,24}）)?》(?:\s*第[一二三四五六七八九十百千万零〇0-9]+条(?:之[一二三四五六七八九十]+)?(?:第[一二三四五六七八九十0-9]+款)?(?:第[一二三四五六七八九十0-9]+项)?)?/g;
  const caseNoRe = /[（(](?:19|20)\d{2}[）)][\u4e00-\u9fa5]{1,3}\d{0,4}[\u4e00-\u9fa5]{1,8}\d+号(?:民事|刑事|行政|执行|赔偿)?(?:判决书|裁定书|调解书|决定书)?/g;
  const docNoRe = /[\u4e00-\u9fa5]{1,8}〔(?:19|20)\d{2}〕\d+号/g;
  const guidingRe = /最高人民法院指导性?案例第?[一二三四五六七八九十百0-9]+号/g;

  for (const re of [statuteRe, caseNoRe, docNoRe, guidingRe]) {
    for (const m of s.matchAll(re)) {
      const item = m[0].replace(/\s+/g, "").trim();
      if (item.length >= 4) found.add(item);
    }
  }
  const looseCaseRe = /[（(](?:19|20)\d{2}[）)][^\s，。；（）()]{2,24}\d+号/g;
  for (const m of s.matchAll(looseCaseRe)) {
    const candidate = m[0].replace(/\s+/g, "").trim();
    if (![...found].some((f) => f.includes(candidate) || candidate.includes(f))) {
      unrecognizedSuspectedCaseNos.add(candidate);
    }
  }
  return {
    citations: [...found],
    unrecognizedSuspectedCaseNos: [...unrecognizedSuspectedCaseNos],
  };
}

export function extractSections(sections = []) {
  if (!Array.isArray(sections) || sections.length === 0) {
    return { keyPoints: null, courtView: null, holding: null, joined: "" };
  }
  const keyPointParts = [];
  const viewParts = [];
  const holdingParts = [];
  const allParts = [];
  for (const s of sections) {
    const name = String(s?.section_name || "").trim();
    const val = String(s?.section_value || "").trim();
    if (!val) continue;
    allParts.push(name ? `【${name}】\n${val}` : val);
    if (/裁判要点|裁判要旨|案例要旨/.test(name)) keyPointParts.push(val);
    else if (/裁判理由|裁判分析|本院认为|法院认为|审理分析/.test(name)) viewParts.push(val);
    if (/裁判结果|判决结果|裁定结果/.test(name)) holdingParts.push(val);
  }
  return {
    keyPoints: keyPointParts.length > 0 ? keyPointParts.join("\n\n") : null,
    courtView: viewParts.length > 0 ? viewParts.join("\n\n") : null,
    holding: holdingParts.length > 0 ? holdingParts.join("\n\n") : null,
    joined: allParts.join("\n\n"),
  };
}

function inspectUpstreamJson(parsed) {
  const reasons = [];
  if (!Array.isArray(parsed) && parsed && typeof parsed === "object") {
    if (parsed.ok === false) reasons.push("upstream_ok_false");
    if (parsed.incomplete || parsed.upstreamIncomplete) reasons.push("upstream_incomplete");
    if (parsed.partialSuccess) reasons.push("upstream_partial_success");
    if (Array.isArray(parsed.errors) && parsed.errors.length > 0) reasons.push(`upstream_errors_${parsed.errors.length}`);
  }
  return { upstreamIncomplete: reasons.length > 0, reasons };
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
  const arr = Array.isArray(values) ? values : values ? [values] : [];
  const out = [];
  for (const v of arr) {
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
      "all-validity",
      "allow-partial",
      "allow-custom-endpoint",
      "allow-raw-text",
      "confirm-external-send",
      "help",
    ],
  });

  const timeoutMs = parseIntOpt(opts.timeout, 30000, "timeout");
  const allowCustomEndpoint = parseBool(opts["allow-custom-endpoint"], false);
  const allowPartial = parseBool(opts["allow-partial"], false);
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
      const checked = validateYuandianToolResponse("yuandian_get_user_balance", resp.payload);
      if (!checked.ok) {
        result = { ok: false, tool: "yuandian-fallback", ...safeCfg, ...checked };
      } else {
        const bal = checked.data;
        result = {
          ok: true,
          tool: "yuandian-fallback",
          ...safeCfg,
          pointBalance: bal?.pointBalance ?? null,
          countBalance: bal?.countBalance ?? null,
          message: `元典智库回退接口就绪（Token 来源：${cfg.source}，目标主机：${resp.endpointHost}，剩余积分：${bal?.pointBalance ?? "未知"}）。`,
        };
      }
    }
  } else if (cmd === "search-case") {
    const plan = resolveCaseSearchPlan(opts);
    const { mode, limit, toolName, toolArgs } = plan;

    const resp = await callYuandianMcp(toolName, toolArgs, callOpts);
    if (!resp.ok) {
      result = { ok: false, source: "yuandian", mode, toolName, sentArgs: toolArgs, ...resp };
    } else {
      const checked = validateYuandianToolResponse(toolName, resp.payload);
      if (!checked.ok) {
        result = { ok: false, source: "yuandian", mode, toolName, sentArgs: toolArgs, ...checked };
      } else {
        const rawList = checked.list;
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
          endpointHost: resp.endpointHost,
          mode,
          toolName,
          sentArgs: toolArgs,
          platformTotal: checked.total,
          total: checked.total,
          returnedCount: rows.length,
          count: rows.length,
          truncationNote: mode === "semantic" ? "语义检索为 Top-K 相关性召回，不返回全库命中总量（platformTotal 为 null），不可直接作为类案抽样总体分母。" : undefined,
          rows,
        };
      }
    }
  } else if (cmd === "case-detail") {
    const targets = [];
    let skippedCount = 0;
    let upstreamStatus = { upstreamIncomplete: false, reasons: [] };

    for (const id of opts.id || []) {
      targets.push({ case_id: String(id).trim(), case_kind: opts.kind || undefined });
    }
    if (opts["case-no"]) {
      targets.push({ case_number: String(opts["case-no"]).trim(), case_kind: opts.kind || undefined });
    }
    if (opts["from-file"]) {
      const parsed = JSON.parse(readTextFileSmart(opts["from-file"]));
      upstreamStatus = inspectUpstreamJson(parsed);
      if (upstreamStatus.upstreamIncomplete && !allowPartial) {
        result = {
          ok: false,
          source: "yuandian",
          upstreamIncomplete: true,
          upstreamReasons: upstreamStatus.reasons,
          actionRequired: "UPSTREAM_INCOMPLETE",
          error: "上游检索结果不完整或失败，默认拒绝继续抓取案例详情。如确需处理已取得记录，请传入 --allow-partial。",
        };
      } else {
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
          } else {
            skippedCount += 1;
          }
        }
      }
    }
    if (!result) {
      if (targets.length === 0) {
        throw new Error("case-detail 需要传入至少一个 --id、--case-no 或 --from-file");
      }

      const saveDir = opts["save-dir"] ? path.resolve(opts["save-dir"]) : null;
      const items = [];
      const errors = [];
      let succeededRequests = 0;

      for (const t of targets) {
        const args = stripEmpty(t);
        try {
          const resp = await callYuandianMcp("yuandian_get_case_detail", args, callOpts);
          if (!resp.ok) {
            errors.push({ query: args, error: resp.error, errorType: resp.actionRequired || "REQUEST_ERROR" });
            continue;
          }
          const checked = validateYuandianToolResponse("yuandian_get_case_detail", resp.payload);
          if (!checked.ok) {
            errors.push({ query: args, error: checked.error, errorType: checked.errorType, bizCode: checked.bizCode });
            continue;
          }
          const dataList = checked.list;
          if (dataList.length === 0) {
            errors.push({ query: args, error: resp.payload?.message || "未查询到案例详情", errorType: "NOT_FOUND" });
            continue;
          }
          let validForTarget = 0;
          for (const d of dataList) {
            const sec = extractSections(d.section);
            const rawFullText = String(d.content || "").trim();
            const hasRawFullText = rawFullText.length > 0;
            const exportBody = rawFullText || sec.joined;
            if (!exportBody || !String(d.title || "").trim()) {
              errors.push({
                query: args,
                caseId: d.case_id || t.case_id || null,
                error: "案例详情缺少正文内容或标题，已拒绝作为有效文书返回",
                errorType: "EMPTY_BODY",
              });
              continue;
            }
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
              keyPoints: sec.keyPoints,
              appliedLaws: d.applied_laws || [],
              establishedFacts: d.established_facts || null,
              courtView: d.court_reasoning || sec.courtView || null,
              holding: d.judgment_result || sec.holding || null,
              hasRawFullText,
              fullTextLength: rawFullText.length,
              fullText: rawFullText,
              sectionsText: sec.joined || null,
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
                  !hasRawFullText ? "说明：接口未返回原始完整全文，以下为结构化栏目内容，引用前请核对原判决书。" : null,
                  normalized.url ? `来源链接（元典智库，${normalized.shareAccess || "unknown"}）：${normalized.url}` : null,
                ],
                exportBody,
              );
              normalized.savedFile = saved;
            }
            items.push(normalized);
            validForTarget += 1;
          }
          if (validForTarget > 0) succeededRequests += 1;
        } catch (err) {
          errors.push({ query: args, error: err?.message || String(err), errorType: "RUNTIME_EXCEPTION" });
        }
      }
      const failedCount = errors.length;
      const ok = failedCount === 0 && skippedCount === 0 && items.length > 0 && !upstreamStatus.upstreamIncomplete;
      result = {
        ok,
        partialSuccess: !ok && items.length > 0,
        upstreamIncomplete: upstreamStatus.upstreamIncomplete || undefined,
        skippedCount: skippedCount > 0 ? skippedCount : undefined,
        source: "yuandian",
        requestedCount: targets.length,
        succeededCount: succeededRequests,
        failedCount,
        returnedDocCount: items.length,
        count: items.length,
        items,
        errors: errors.length > 0 ? errors : undefined,
      };
    }
  } else if (cmd === "search-law") {
    const plan = resolveLawSearchPlan(opts);
    const { mode, limit, requestedValidity, toolName, toolArgs } = plan;

    const resp = await callYuandianMcp(toolName, toolArgs, callOpts);
    if (!resp.ok) {
      result = { ok: false, source: "yuandian", mode, toolName, sentArgs: toolArgs, ...resp };
    } else {
      const checked = validateYuandianToolResponse(toolName, resp.payload);
      if (!checked.ok) {
        result = { ok: false, source: "yuandian", mode, toolName, sentArgs: toolArgs, ...checked };
      } else {
        const recordType = mode === "regulation" ? "law" : "article";
        let validityMismatchCount = 0;
        const rows = checked.list.slice(0, limit).map((it, idx) => {
          const validityStatus = it.validity_status || null;
          const validityPresent = Boolean(validityStatus);
          const validityMismatch = Boolean(
            requestedValidity &&
              validityPresent &&
              !requestedValidity.split(/[\s,，]+/).some((v) => String(validityStatus).includes(v)),
          );
          if (validityMismatch) validityMismatchCount += 1;
          const validityMatchesRequest = requestedValidity ? validityPresent && !validityMismatch : validityPresent;
          return {
            index: idx + 1,
            source: "yuandian",
            recordType,
            regulationId: it.regulation_id || (mode === "regulation" ? it.id : null) || null,
            articleId: it.article_id || (mode !== "regulation" ? it.id : null) || null,
            title: it.article_title || it.regulation_name || it.title || "",
            regulationName: it.regulation_name || it.title || null,
            articleNumber: it.article_number || null,
            documentNumber: it.document_number || null,
            issuingAuthority: it.issuing_authority || null,
            primaryEffectLevel: it.primary_effect_level || null,
            secondaryEffectLevel: it.secondary_effect_level || null,
            validityStatus,
            validityPresent,
            validityMatchesRequest,
            validityVerified: validityMatchesRequest,
            validityMismatch,
            validityWarning: !validityPresent
              ? "结果未返回时效状态，禁止直接认定现行有效，请调用 law-detail 复核"
              : validityMismatch
                ? `返回时效性（${validityStatus}）与请求条件（${requestedValidity}）不一致`
                : undefined,
            publicationDate: normalizeDateIso(it.publication_date).iso || it.publication_date || null,
            effectiveDate: normalizeDateIso(it.effective_date).iso || it.effective_date || null,
            region: it.region || null,
            score: it.score ?? it._score ?? null,
            snippet: String(it.content || "").replace(/\s+/g, " ").trim().slice(0, 360),
            url: it.url || null,
          };
        });
        result = {
          ok: validityMismatchCount === 0,
          incomplete: validityMismatchCount > 0 || undefined,
          validityMismatchCount: validityMismatchCount > 0 ? validityMismatchCount : undefined,
          source: "yuandian",
          endpointHost: resp.endpointHost,
          mode,
          recordType,
          toolName,
          sentArgs: toolArgs,
          requestedValidity,
          platformTotal: checked.total,
          total: checked.total,
          returnedCount: rows.length,
          count: rows.length,
          truncationNote: mode === "semantic" ? "语义检索为 Top-K 召回，不返回全库命中总量。" : undefined,
          rows,
        };
      }
    }
  } else if (cmd === "law-detail") {
    const detailType = (opts.type || (opts.article ? "article" : "auto")).toLowerCase();
    if (!["auto", "law", "article"].includes(detailType)) {
      throw new Error(`不支持的 law-detail --type: "${detailType}"（支持 auto|law|article）`);
    }
    const targets = [];
    const preErrors = [];
    let skippedCount = 0;
    let upstreamStatus = { upstreamIncomplete: false, reasons: [] };

    for (const id of opts.id || []) {
      if (opts.article) {
        throw new Error("按条号查询必须使用 --name <法规名> --article <条号>，禁止将 --id 与 --article 混用");
      }
      if (detailType === "auto") {
        throw new Error(`直接传入裸 --id "${id}" 时无法自动判别法规 ID 还是法条 ID，请显式指定 --type law 或 --type article`);
      }
      targets.push({ id: String(id).trim(), type: detailType, refDate: opts["ref-date"] || undefined });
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
      upstreamStatus = inspectUpstreamJson(parsed);
      if (upstreamStatus.upstreamIncomplete && !allowPartial) {
        result = {
          ok: false,
          source: "yuandian",
          upstreamIncomplete: true,
          upstreamReasons: upstreamStatus.reasons,
          actionRequired: "UPSTREAM_INCOMPLETE",
          error: "上游法规/法条检索结果不完整或失败，默认拒绝继续抓取详情。如确需处理已取得记录，请传入 --allow-partial。",
        };
      } else {
        const fileDefaultType =
          parsed?.recordType ||
          (parsed?.mode === "regulation" ? "law" : parsed?.mode === "article" || parsed?.mode === "semantic" ? "article" : null);
        const list = Array.isArray(parsed) ? parsed : parsed.rows || parsed.items || [];
        for (const row of list) {
          const inferredType = detailType !== "auto"
            ? detailType
            : row.recordType || fileDefaultType || (row.articleId && !row.regulationId ? "article" : row.regulationId && !row.articleId ? "law" : null);
          if (inferredType === "article") {
            if (row.articleId) {
              targets.push({
                id: row.articleId,
                type: "article",
                expectedArticleNumber: row.articleNumber || undefined,
                refDate: opts["ref-date"] || undefined,
              });
            } else {
              skippedCount += 1;
              preErrors.push({ rowTitle: row.title || null, error: "记录类型为法条（article），但缺少 articleId，已拒绝退回整部法规 ID", errorType: "MISSING_ARTICLE_ID" });
            }
          } else if (inferredType === "law") {
            if (row.regulationId) {
              targets.push({ id: row.regulationId, type: "law", refDate: opts["ref-date"] || undefined });
            } else {
              skippedCount += 1;
              preErrors.push({ rowTitle: row.title || null, error: "记录类型为法规（law），但缺少 regulationId", errorType: "MISSING_REGULATION_ID" });
            }
          } else {
            skippedCount += 1;
            preErrors.push({ rowTitle: row.title || null, error: "无法判别记录是法规还是法条（缺少 recordType 且同时存在或缺失双 ID），请传 --type law 或 --type article", errorType: "AMBIGUOUS_RECORD_TYPE" });
          }
        }
      }
    }

    if (!result) {
      if (targets.length === 0 && preErrors.length === 0) {
        throw new Error("law-detail 需要传入 --id、--name（可选配 --article）或 --from-file");
      }

      const saveDir = opts["save-dir"] ? path.resolve(opts["save-dir"]) : null;
      const items = [];
      const errors = [...preErrors];
      let succeededRequests = 0;

      for (const t of targets) {
        const isArticle = t.type === "article";
        const toolName = isArticle ? "yuandian_get_legal_article_detail" : "yuandian_get_law_or_regulation_detail";
        const requestedRefDate = t.refDate || opts["ref-date"] || null;
        const toolArgs = isArticle
          ? stripEmpty({
              article_id: t.id,
              regulation_name: t.name,
              article_number: t.article,
              reference_date: requestedRefDate || undefined,
            })
          : stripEmpty({
              regulation_id: t.id,
              regulation_name: t.name,
              reference_date: requestedRefDate || undefined,
            });
        try {
          const resp = await callYuandianMcp(toolName, toolArgs, callOpts);
          if (!resp.ok) {
            errors.push({ query: toolArgs, requestedType: t.type, error: resp.error, errorType: resp.actionRequired || "REQUEST_ERROR" });
            continue;
          }
          const checked = validateYuandianToolResponse(toolName, resp.payload);
          if (!checked.ok) {
            errors.push({ query: toolArgs, requestedType: t.type, error: checked.error, errorType: checked.errorType, bizCode: checked.bizCode });
            continue;
          }
          const d = checked.data;
          const fullText = String(d.content || "").trim();
          const title = d.article_title || d.regulation_name || d.title || "";
          if (!fullText || !title) {
            errors.push({ query: toolArgs, requestedType: t.type, error: "法规/法条详情正文为空或缺少名称", errorType: "EMPTY_BODY" });
            continue;
          }
          const pubIso = normalizeDateIso(d.publication_date).iso || d.publication_date || null;
          const effIso = normalizeDateIso(d.effective_date).iso || d.effective_date || null;
          const expIso = normalizeDateIso(d.expiration_date || d.abolish_date || d.repeal_date || d.invalid_date).iso || null;
          const validityStatus = d.validity_status || null;
          const normArt = (s) => String(s || "").replace(/\s+/g, "").replace(/^第/, "").replace(/条$/, "");
          const expectedArt = t.expectedArticleNumber || t.article || null;
          const actualArt = d.article_number || null;
          if (expectedArt && actualArt && normArt(expectedArt) !== normArt(actualArt)) {
            errors.push({
              query: toolArgs,
              requestedType: t.type,
              error: `返回法条号与预期不一致：预期 ${expectedArt}，实际 ${actualArt}`,
              errorType: "ARTICLE_NUMBER_MISMATCH",
            });
            continue;
          }
          let refDateVerified = undefined;
          let refDateNote = undefined;
          if (requestedRefDate) {
            const isActiveNow = Boolean(validityStatus && /现行有效/.test(String(validityStatus)));
            const isRepealed = Boolean(validityStatus && /失效|废止|修改|修订/.test(String(validityStatus)));
            if (!effIso || effIso > requestedRefDate) {
              refDateVerified = false;
              refDateNote = "施行日期缺失或晚于基准日";
            } else if (isActiveNow) {
              refDateVerified = true;
            } else if (isRepealed) {
              if (expIso) {
                refDateVerified = requestedRefDate < expIso;
                if (!refDateVerified) refDateNote = `法规已于 ${expIso} 失效，不适用于基准日 ${requestedRefDate}`;
              } else {
                refDateVerified = false;
                refDateNote = `法规当前状态为“${validityStatus}”且缺少明确失效日期，无法确认基准日 ${requestedRefDate} 是否有效`;
              }
            } else {
              refDateVerified = false;
              refDateNote = "缺少完整时效区间，需人工复核历史版本";
            }
          }
          const normalized = {
            source: "yuandian",
            requestedType: t.type,
            type: d.type || (isArticle ? "法条" : "法规"),
            regulationId: d.regulation_id || (!isArticle ? d.id : null) || null,
            articleId: d.article_id || (isArticle ? d.id : null) || null,
            title,
            regulationName: d.regulation_name || d.title || null,
            articleNumber: d.article_number || t.article || null,
            documentNumber: d.document_number || null,
            issuingAuthority: d.issuing_authority || null,
            primaryEffectLevel: d.primary_effect_level || null,
            secondaryEffectLevel: d.secondary_effect_level || null,
            validityStatus,
            validityVerified: Boolean(validityStatus),
            requestedRefDate: requestedRefDate || undefined,
            refDateVerified,
            refDateNote,
            publicationDate: pubIso,
            effectiveDate: effIso,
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
              normalized.articleId || normalized.regulationId,
              [
                `法规名称：${normalized.title}`,
                normalized.articleNumber ? `条号：${normalized.articleNumber}` : null,
                normalized.issuingAuthority ? `制定机关：${normalized.issuingAuthority}` : null,
                normalized.documentNumber ? `发文字号：${normalized.documentNumber}` : null,
                normalized.publicationDate ? `公布日期：${normalized.publicationDate}` : null,
                normalized.effectiveDate ? `施行日期：${normalized.effectiveDate}` : null,
                normalized.validityStatus ? `时效性：${normalized.validityStatus}` : "时效性：未知（未核验）",
                requestedRefDate ? `历史参考日期：${requestedRefDate}（版本核验：${refDateVerified ? "已初步核对" : "待核验"}）` : null,
                normalized.url ? `来源链接（元典智库，${normalized.shareAccess || "unknown"}）：${normalized.url}` : null,
              ],
              normalized.fullText,
            );
            normalized.savedFile = saved;
          }
          items.push(normalized);
          succeededRequests += 1;
        } catch (err) {
          errors.push({ query: toolArgs, requestedType: t.type, error: err?.message || String(err), errorType: "RUNTIME_EXCEPTION" });
        }
      }
      const failedCount = errors.length;
      const ok = failedCount === 0 && skippedCount === 0 && items.length > 0 && !upstreamStatus.upstreamIncomplete;
      result = {
        ok,
        partialSuccess: !ok && items.length > 0,
        upstreamIncomplete: upstreamStatus.upstreamIncomplete || undefined,
        skippedCount: skippedCount > 0 ? skippedCount : undefined,
        source: "yuandian",
        requestedCount: targets.length + preErrors.length,
        succeededCount: succeededRequests,
        failedCount,
        returnedDocCount: items.length,
        count: items.length,
        items,
        errors: errors.length > 0 ? errors : undefined,
      };
    }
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
      let unrecognizedSuspectedCaseNos = [];
      let sentMode = "structured_citations_only";
      if (allowRawText && confirmExternalSend) {
        outboundText = String(rawText);
        sentMode = "raw_text_confirmed";
      } else {
        const extracted = extractStructuredLegalCitations(rawText);
        extractedCitations = extracted.citations;
        unrecognizedSuspectedCaseNos = extracted.unrecognizedSuspectedCaseNos;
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
          if (!resp.ok) {
            result = { ok: false, source: "yuandian", sentMode, ...resp };
          } else {
            const checked = validateYuandianToolResponse("yuandian_hall_detect", resp.payload);
            result = checked.ok
              ? {
                  ok: true,
                  source: "yuandian",
                  endpointHost: resp.endpointHost,
                  sentMode,
                  extractedCount: sentMode === "structured_citations_only" ? extractedCitations.length : undefined,
                  unrecognizedSuspectedCaseNos: unrecognizedSuspectedCaseNos.length > 0 ? unrecognizedSuspectedCaseNos : undefined,
                  sentCharCount: outboundText.length,
                  result: resp.payload,
                }
              : { ok: false, source: "yuandian", endpointHost: resp.endpointHost, sentMode, ...checked };
          }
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

const isEntry = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
})();
if (isEntry) {
  main().catch((err) => {
    console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2));
    process.exit(1);
  });
}
