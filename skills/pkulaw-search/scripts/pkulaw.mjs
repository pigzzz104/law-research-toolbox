#!/usr/bin/env node
/**
 * 北大法宝 V6 浏览器自动化检索、筛选与文档下载工具（基于 ego-runtime.mjs）。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  acquireSiteRateGuard,
  buildLegalRis,
  clearSiteCooldown,
  closeTaskSpaceById,
  ensureZoteroRunning,
  getRateGuardStatus,
  loadTargetsFromOpts,
  parseBool,
  parseCliArgs,
  parseIntOpt,
  probeZoteroLocalApi,
  recordSiteCooldown,
  resolveYuandianToken,
  runDoctor,
  runEgoScript,
} from "./ego-runtime.mjs";

const USAGE = `北大法宝 V6 浏览器自动化检索工具 (pkulaw.mjs)

用法:
  node pkulaw.mjs <命令> [选项]

命令:
  doctor         检查运行环境（Node.js、ego-browser、zotero-mcp、元典回退与限流冷却状态）
  ensure-zotero  检查 Zotero 桌面端与本地 API 是否就绪，未运行时自动后台启动并等待就绪
  clear-cooldown 清除本地记录的北大法宝风控冷却期（确认风控已解除后使用）
  login-check    检查登录态；未登录时打开登录页并保持窗口，提示用户手动登录
  wait-login     在用户手动完成后复核登录态并接管浏览器会话（未完成时自动再次移交）
  search         普通检索（支持司法案例 / 法律法规 + 左侧多维筛选 + 排序/翻页）
  advanced       高级检索（多字段 + 逻辑词 + 段落限定 + 词距 + 左侧多维筛选）
  detail         提取单篇/多篇文书完整结构化内容（元数据 + 全文 + 本院认为/裁判结果）
  download       下载北大法宝官方导出文档（Word/WPS/PDF/TXT/HTML/纯净版）
  close          关闭并清理 ego-browser 任务空间

通用选项:
  --space-id <N>         复用已有的 ego-browser TaskSpace ID
  --keep-space           命令结束后不关闭 TaskSpace
  --allow-external-space 显式授权复用或关闭非本站点登记的 TaskSpace
  --timeout <ms>         页面导航超时毫秒数（默认 30000）
  --ignore-cooldown      忽略本地记录的风控冷却期强制继续（慎用）
  --no-throttle          跳过跨命令防限流节流等待（仅调试用，易触发风控）
  --allow-partial        上游检索结果不完整时显式授权继续部分处理
  --overwrite            单篇 --out 目标已存在时显式允许覆盖
  --out <path>           将 JSON/文本结果保存到绝对路径

search 选项:
  --db <case|law>      数据库频道：case(司法案例, 默认) | law(法律法规)
  --q <text>           检索关键词
  --filter <维度=值>   左侧筛选条件，可重复传入多次（支持中文维度名或 searchname）
  --sort <mode>        排序：relevance(相关度) | date-desc(审结/公布日期降序) | date-asc(升序)
  --page <N>           页码（从 1 开始，默认 1）
  --limit <N>          返回条数上限（默认 20）

advanced 选项:
  --db <case|law>      数据库频道：case(默认) | law
  --title / --title2 / --title-op <并且|或者|不含>
  --fulltext / --fulltext2 / --fulltext-op <并且|或者|不含>
  --section <name>     全文段落限定（案例库）：不限|审理经过|辩方观点|诉讼请求|争议焦点|法院查明|法院认为|裁判结果
  --proximity <mode>   全文词距（仅 --section 不限时有效）：同篇|同段|同句|间隔（配 --distance <N>）
  --case-no / --case-no2 / --case-no-op
  --gist / --gist2 / --gist-op
  --party / --party2 / --party-op
  --filter <维度=值>   检索后左侧聚类筛选，可多次传入
  --sort / --page / --limit

detail / download 选项:
  --url <url>          文书详情页 URL，可重复传入多次
  --urls-file <path>   包含 URL 列表的文本或检索结果 JSON 文件路径
  --delay <ms>         批量抓取/下载拟人节流基线（detail 默认 4000，download 默认 5000，自动叠加 ±30% 随机抖动）
  --format <fmt>       下载格式：word(默认)|wps|pdf|txt|html|pure
  --keep-fields <bool> 是否保留字段信息（默认 true）
  --keep-related <bool> 是否保留法宝联想（默认 false）
  --out-dir <dir>      下载保存目录（绝对路径）
  --out <file>         单篇下载保存的完整绝对路径
`;

function parsePkulawFieldsMap(fields = []) {
  const map = {};
  for (const line of fields) {
    const m = String(line || "").match(/^([^：:]+)[：:]\s*(.+)$/);
    if (!m) continue;
    const key = m[1].replace(/\s+/g, "").trim();
    const val = m[2].replace(/\s+/g, " ").trim();
    if (key && val) map[key] = val;
  }
  return map;
}

function parseDateParts(rawDate) {
  const m = String(rawDate || "").match(/(\d{4})[.\-/年](\d{1,2})?(?:[.\-/月](\d{1,2}))?/);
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

function stripUndefined(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== ""));
}

function buildPkulawZoteroPayload(doc) {
  const fmap = parsePkulawFieldsMap(doc.fields || []);
  const isLaw = /\/chl\//i.test(doc.url || "") || /^CLI\.\d+\./i.test(doc.fbCode || "");
  if (isLaw) {
    const authority = fmap["制定机关"] || fmap["发布部门"] || undefined;
    const number = fmap["发文字号"] || undefined;
    const { iso: enactedIso, dateParts } = parseDateParts(fmap["公布日期"] || fmap["发布日期"]);
    const noteLines = [
      doc.fbCode ? `法宝引证码: ${doc.fbCode}` : null,
      fmap["施行日期"] ? `施行日期: ${fmap["施行日期"]}` : null,
      fmap["时效性"] ? `时效性: ${fmap["时效性"]}` : null,
      fmap["效力位阶"] ? `效力位阶: ${fmap["效力位阶"]}` : null,
    ].filter(Boolean);
    const tags = [...new Set(["北大法宝", fmap["效力位阶"], fmap["时效性"], fmap["法规类别"]].filter(Boolean))];
    const cslJson = stripUndefined({
      type: "legislation",
      title: doc.title,
      authority,
      number,
      issued: dateParts ? { "date-parts": dateParts } : undefined,
      note: noteLines.join("\n") || undefined,
      URL: doc.url,
      language: "zh-CN",
    });
    const dedupeKey = [
      "law",
      doc.fbCode || "",
      (doc.title || "").replace(/\s+/g, ""),
      number || "",
      enactedIso || "",
    ].join("|");
    return {
      cslJson,
      updateFields: stripUndefined({
        nameOfAct: doc.title,
      }),
      conditionalDateFields: stripUndefined({
        dateEnacted: enactedIso,
      }),
      readBackRequired: true,
      dedupeKey,
      dedupeQuery: doc.fbCode || number || doc.title || "",
      tags,
      offlineRis: buildLegalRis([{ zoteroPayload: { cslJson, tags } }]),
    };
  }
  const court = fmap["审理法院"] || undefined;
  const caseNo = fmap["案号"] || undefined;
  const docType = fmap["文书类型"] || undefined;
  const { iso: decidedIso, dateParts } = parseDateParts(fmap["审结日期"] || fmap["裁判日期"]);
  const rawCause = (fmap["案由"] || "").replace(/案由释义$/g, "").replace(/注(?=>|\s|$)/g, "").trim();
  const leafCause = rawCause ? rawCause.split(">").map((s) => s.trim()).filter(Boolean).pop() : undefined;
  const noteLines = [
    doc.fbCode ? `法宝引证码: ${doc.fbCode}` : null,
    docType ? `文书类型: ${docType}` : null,
    fmap["审理程序"] ? `审理程序: ${fmap["审理程序"]}` : null,
    fmap["结果类型"] ? `结果类型: ${fmap["结果类型"]}` : null,
    fmap["参照级别"] ? `参照级别: ${fmap["参照级别"]}` : null,
  ].filter(Boolean);
  const tags = [...new Set(["北大法宝", leafCause, fmap["案件类型"], fmap["参照级别"]].filter(Boolean))];
  const cslJson = stripUndefined({
    type: "legal_case",
    title: doc.title,
    authority: court,
    number: caseNo,
    issued: dateParts ? { "date-parts": dateParts } : undefined,
    note: noteLines.join("\n") || undefined,
    URL: doc.url,
    language: "zh-CN",
  });
  const dedupeKey = [
    "case",
    doc.fbCode || "",
    caseNo || "",
    court || "",
    docType || "",
    decidedIso || "",
  ].join("|");
  return {
    cslJson,
    updateFields: stripUndefined({
      caseName: doc.title,
      court,
    }),
    conditionalDateFields: stripUndefined({
      dateDecided: decidedIso,
    }),
    readBackRequired: true,
    dedupeKey,
    dedupeQuery: doc.fbCode || caseNo || doc.title || "",
    tags,
    offlineRis: buildLegalRis([{ zoteroPayload: { cslJson, tags } }]),
  };
}

export function parsePkulawJudgmentSections(fullText) {
  const raw = String(fullText || "").trim();
  const bodyPresent = raw.length > 0;
  const previewGateRe = /(开通VIP查看全文|购买VIP查看全文|暂无查看权限|无权查看全文|请登录后查看完整内容|登录后查看完整正文|仅展示部分内容)/;
  const truncatedPreview = previewGateRe.test(raw);
  const fullTextUsable = bodyPresent && !truncatedPreview;
  if (!bodyPresent) {
    return {
      bodyPresent: false,
      fullTextUsable: false,
      bodyMissing: true,
      truncatedPreview: false,
      courtViewFound: false,
      holdingFound: false,
      boundaryAmbiguous: false,
      courtView: null,
      holding: null,
    };
  }

  const lines = raw.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  const viewStartRe = /^(本院认为|本院再审认为|本院经审查认为|经审查，本院认为|本院经审理认为)/;
  const lowerQuoteStartRe = /^(?:一审法院认为|原审法院认为|原审认为|原判决认为|原裁定认为)/;
  const holdingRe = /(判决如下|裁定如下|决定如下|调解协议如下)[：:]?/;
  const signatureRe = /^(?:审\s*判\s*长|审\s*判\s*员|代理审判员|人民陪审员|书\s*记\s*员|法\s*官\s*助\s*理)(?:[\s：:]|$)|^[二〇零一二三四五六七八九十○Ｏ0-9]{4}年[一二三四五六七八九十0-9]{1,2}月[一二三四五六七八九十0-9]{1,3}日$|^附[：:]\s*相关法律条文/;

  const viewCandidates = [];
  for (let idx = 0; idx < lines.length; idx++) {
    if (viewStartRe.test(lines[idx]) && !lowerQuoteStartRe.test(lines[idx])) {
      viewCandidates.push(idx);
    }
  }
  const courtViewIdx = viewCandidates.length > 0 ? viewCandidates[viewCandidates.length - 1] : -1;

  const holdingCandidates = [];
  if (courtViewIdx >= 0) {
    for (let idx = courtViewIdx; idx < lines.length; idx++) {
      const m = lines[idx].match(holdingRe);
      if (m) holdingCandidates.push({ idx, offset: m.index ?? 0 });
    }
  }
  const chosenHolding = holdingCandidates.length > 0 ? holdingCandidates[holdingCandidates.length - 1] : null;
  const boundaryAmbiguous = viewCandidates.length > 1 || holdingCandidates.length > 1;

  let courtView = null;
  let holding = null;

  if (courtViewIdx >= 0) {
    if (chosenHolding) {
      if (chosenHolding.idx === courtViewIdx) {
        const beforePart = lines[courtViewIdx].slice(0, chosenHolding.offset).trim();
        courtView = beforePart || null;
      } else {
        const viewLines = lines.slice(courtViewIdx, chosenHolding.idx);
        const beforeInline = lines[chosenHolding.idx].slice(0, chosenHolding.offset).trim();
        if (beforeInline) viewLines.push(beforeInline);
        courtView = viewLines.join("\n") || null;
      }
    } else {
      let endIdx = lines.length;
      for (let idx = courtViewIdx + 1; idx < lines.length; idx++) {
        if (signatureRe.test(lines[idx])) {
          endIdx = idx;
          break;
        }
      }
      courtView = lines.slice(courtViewIdx, endIdx).join("\n") || null;
    }
  }

  if (chosenHolding) {
    const firstHoldingLine = lines[chosenHolding.idx].slice(chosenHolding.offset).trim();
    const outLines = firstHoldingLine ? [firstHoldingLine] : [];
    for (let idx = chosenHolding.idx + 1; idx < lines.length; idx++) {
      if (signatureRe.test(lines[idx])) break;
      outLines.push(lines[idx]);
    }
    holding = outLines.join("\n") || null;
  }

  return {
    bodyPresent,
    fullTextUsable,
    bodyMissing: false,
    truncatedPreview,
    courtViewFound: Boolean(courtView),
    holdingFound: Boolean(holding),
    boundaryAmbiguous,
    courtView,
    holding,
  };
}

function parseFilters(rawFilters) {
  return rawFilters.map((f) => {
    const idx = f.indexOf("=");
    if (idx === -1) throw new Error(`筛选参数格式错误（应为 "维度=值"）: ${f}`);
    return { dim: f.slice(0, idx).trim(), value: f.slice(idx + 1).trim() };
  });
}

const PKULAW_HELPERS = String.raw`
async function installHttpStatusProbe(page) {
  await page.evaluate(() => {
    if (window.__pkulawHttpProbeInstalled) return;
    window.__pkulawHttpProbeInstalled = true;
    window.__pkulawHttp429 = [];
    const record = (status, url) => {
      if (status === 429) {
        window.__pkulawHttp429.push({ status, url: String(url || ""), at: Date.now() });
      }
    };
    const origFetch = window.fetch;
    if (typeof origFetch === "function") {
      window.fetch = function(...args) {
        return origFetch.apply(this, args).then((res) => {
          if (res && res.status === 429) record(res.status, res.url || args[0]);
          return res;
        });
      };
    }
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function(method, url, ...rest) {
      this.__pkulawUrl = url;
      return origOpen.call(this, method, url, ...rest);
    };
    XMLHttpRequest.prototype.send = function(...args) {
      this.addEventListener("loadend", function() {
        if (this.status === 429) record(this.status, this.responseURL || this.__pkulawUrl);
      });
      return origSend.apply(this, args);
    };
  }).catch(() => {});
}

async function detectAuthAndCaptcha(page) {
  const captchaRequired = await detectVisibleCaptcha(page);
  const info = await page.evaluate(() => {
    const url = location.href;
    const title = document.title;
    const rawBody = (document.body?.innerText || "").trim();
    const bodyText = rawBody.slice(0, 2000);
    const modalText = [
      ...document.querySelectorAll('.layui-layer-content, .el-message__content, .el-message-box__message, .ant-message, .modal-body, .el-dialog__body, .error-tip, .limit-tip'),
    ]
      .filter(el => el.offsetParent !== null)
      .map(el => (el.innerText || "").replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join(" | ");

    let http429Signal = null;
    try {
      const probed = Array.isArray(window.__pkulawHttp429) ? window.__pkulawHttp429 : [];
      if (probed.length > 0) {
        http429Signal = "HTTP 429 (" + (probed[probed.length - 1].url || "xhr/fetch") + ")";
      }
      if (!http429Signal && typeof performance !== "undefined" && typeof performance.getEntriesByType === "function") {
        const navs = performance.getEntriesByType("navigation") || [];
        const resEntries = performance.getEntriesByType("resource") || [];
        const hit = [...navs, ...resEntries].find((e) => Number(e.responseStatus) === 429);
        if (hit) http429Signal = "HTTP 429 (" + (hit.name || url) + ")";
      }
    } catch {}

    const strictRateRe = /(访问过于频繁|操作过于频繁|请求过于频繁|查询过于频繁|点击过于频繁|请稍后再试|触发.{0,4}风控|异常访问|流量异常|访问受限|账号.{0,6}受限|IP.{0,6}受限|今日.{0,10}(上限|次数)|浏览次数已达上限|下载次数已达上限|检索次数已达上限|too many requests|http\s*429|429\s+too\s+many)/i;
    const titleRateRe = /(http\s*429|429\s+too\s+many|too many requests|访问受限|访问过于频繁|操作过于频繁|请求过于频繁)/i;
    const urlRateLimited = /\/(429|limit|forbidden|waf|anti)(\/|$|\?)/i.test(url);
    const titleMatch = title.match(titleRateRe);
    const modalMatch = modalText.match(strictRateRe);
    const hasNormalContent = Boolean(
      document.querySelector('#divFullText, .fulltext, .list-con, .list-wrap, .adv-form-wrap, .result-list, .search-list, .fields')
    );
    const shortErrorMatch = !hasNormalContent && rawBody.length > 0 && rawBody.length < 800
      ? rawBody.match(strictRateRe)
      : null;

    const rateLimited = Boolean(http429Signal || urlRateLimited || titleMatch || modalMatch || shortErrorMatch);
    const rateLimitSignal = http429Signal
      || (modalMatch ? modalText.slice(0, 160) : null)
      || (titleMatch ? title.slice(0, 160) : null)
      || (shortErrorMatch ? shortErrorMatch[0].slice(0, 160) : null)
      || (urlRateLimited ? url : null);

    const headerScope = document.querySelector('header, .header, .logo-nav, .top-nav, .nav-wrap') || document.body || document.documentElement;
    if (!headerScope) {
      return { url, title, loggedIn: false, account: null, onLoginPage: /login|passport|carsi|sso/i.test(url), rateLimited, rateLimitSignal };
    }
    const loginBtns = [...headerScope.querySelectorAll('a, button, span')].filter(el => {
      const t = (el.innerText || "").trim();
      return /^(登录|立即登录|请登录|登录\/注册)$/.test(t) && el.offsetParent !== null;
    });
    const userEl = [...headerScope.querySelectorAll('.user-name, .login-name, .account, [class*="user"], [class*="account"], a, span, div')]
      .find(el => {
        const t = (el.innerText || "").trim();
        if (!t || t.length > 40 || el.offsetParent === null) return false;
        return /^(carsi\d+|fb_|user_|1\d{10}$)/i.test(t) || (el.className?.toString().includes('user-name') && !/登录/.test(t));
      });
    let account = userEl ? userEl.innerText.trim() : null;
    if (!account) {
      const switchOrgMatch = (headerScope.innerText || "").match(/([^\s\n]{2,20})\s*切换登录个人账号/);
      if (switchOrgMatch) account = switchOrgMatch[1];
    }
    const hasLogout = [...document.querySelectorAll('a, span, button')].some(el => /^(退出|退出登录|切换登录个人账号)$/.test((el.innerText || "").trim()));
    const onLoginPage = /login|passport|carsi|sso/i.test(url) || /用户登录|机构登录/.test(title);
    const loggedIn = !rateLimited && !onLoginPage && (!!account || hasLogout || (loginBtns.length === 0 && /pkulaw\.com/.test(url) && !!document.body && hasNormalContent && !/请先登录/.test(bodyText)));
    return { url, title, loggedIn, account, onLoginPage, rateLimited, rateLimitSignal };
  }).catch(() => ({ url: "", title: "", loggedIn: false, account: null, onLoginPage: false, rateLimited: false, rateLimitSignal: null }));
  return { ...info, captchaRequired };
}

async function applyCaseOrLawFacet(page, dim, value, isAdvanced, db) {
  const CASE_DIM_MAP = {
    "案由": "CategoryIntegration",
    "参照级别": "CaseGrade",
    "案件类型": "CaseClass",
    "专题分类": "SubjectClassSpecialType",
    "法院级别": "CourtGrade",
    "审理法院": "LastInstanceCourt",
    "审理程序": "TrialStep",
    "文书类型": "DocumentAttr",
    "审结年份": "LastInstanceDate",
    "结果类型": "CaseResultType",
    "刑罚": "PenaltyCodes",
    "标的额": "AmountOfSubject",
    "案件受理费": "CaseAcceptanceFeeNum",
    "文书篇幅": "WordNum",
    "公开类型": "NoPublicReason",
    "开庭公告": "AnocsInfoList",
  };
  const LAW_DIM_MAP = {
    "相关提示": "RelatedPrompted",
    "效力位阶": "EffectivenessDic",
    "专题分类": "SpecialType",
    "制定机关": "IssueDepartment",
    "时效性": "TimelinessDic",
    "法规类别": "Category",
    "公布年份": "IssueDate",
  };
  const activeMap = db === "law" ? LAW_DIM_MAP : CASE_DIM_MAP;
  const searchname = activeMap[dim] || dim;
  const reverseMap = Object.fromEntries(Object.entries(activeMap).map(([cn, en]) => [en, cn]));
  const dimLabel = reverseMap[dim] || dim;

  if (!isAdvanced) {
    const portSel = 'ul[portid="' + searchname + 'port"]';
    const hasItems = await page.evaluate((sel) => {
      const u = document.querySelector(sel);
      return u ? u.querySelectorAll('a').length : 0;
    }, portSel);
    if (hasItems === 0) {
      const foldSel = 'a.fold[searchname="' + searchname + '"]';
      const foldClicked = await page.evaluate((s) => {
        const el = document.querySelector(s);
        if (!el) return false;
        el.scrollIntoView({ block: 'center' });
        el.click();
        return true;
      }, foldSel);
      if (foldClicked) {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          await page.waitForTimeout(300);
          const cnt = await page.evaluate((sel) => {
            const u = document.querySelector(sel);
            return u ? u.querySelectorAll('a').length : 0;
          }, portSel);
          if (cnt > 0) break;
        }
      }
    }
    const clicked = await page.evaluate(({ portSel, val }) => {
      const u = document.querySelector(portSel);
      if (!u) return { ok: false, reason: "未找到筛选容器 " + portSel };
      const links = [...u.querySelectorAll('a')].filter(a => {
        const t = a.innerText.replace(/\s+/g, ' ').trim();
        return t && t !== '实证应用' && t !== '更多' && t !== '展开';
      });
      let target = links.find(a => a.innerText.replace(/\(\d+\)/g, '').replace(/\s+/g, '').trim() === val.replace(/\s+/g, ''));
      if (!target) target = links.find(a => a.innerText.includes(val));
      if (!target) {
        return { ok: false, reason: "未匹配到选项: " + val, available: links.slice(0, 12).map(a => a.innerText.replace(/\s+/g, ' ').trim()) };
      }
      target.click();
      return { ok: true, matched: target.innerText.replace(/\s+/g, ' ').trim() };
    }, { portSel, val: value });
    if (clicked.ok) await humanWait(page, 2400, 3600);
    return { dim, value, ...clicked };
  }

  const treeIdx = await page.evaluate((targetLabel) => {
    const trees = [...document.querySelectorAll('.left-tree-content')];
    return trees.findIndex(t => {
      const firstLine = (t.innerText || "").split(/\n/)[0].trim();
      return firstLine.includes(targetLabel) || (t.innerText || "").slice(0, 30).includes(targetLabel);
    });
  }, dimLabel);
  if (treeIdx === -1) return { dim, value, ok: false, reason: "高级检索左侧未找到维度: " + dim };

  const isCollapsed = await page.evaluate((idx) => !!document.querySelectorAll('.left-tree-content')[idx]?.querySelector('.noShow-tree-content'), treeIdx);
  if (isCollapsed) {
    await page.evaluate((idx) => {
      const t = document.querySelectorAll('.left-tree-content')[idx];
      const target = t?.querySelector('.add_icon') || t?.querySelector('.noShow-tree-content .content') || t?.querySelector('.noShow-tree-content');
      target?.scrollIntoView({ block: 'center' });
      target?.click();
    }, treeIdx);
    await humanWait(page, 1400, 2200);
  }

  const clickRes = await page.evaluate(({ idx, val }) => {
    const t = document.querySelectorAll('.left-tree-content')[idx];
    if (!t) return { ok: false, reason: "维度节点消失" };
    const candidates = [...t.querySelectorAll('.el-tree-node__label, .label, .custom-tree-node, li, a, span')].filter(el => {
      const txt = (el.innerText || "").trim();
      if (!txt || txt.length > 60 || el.children.length > 2) return false;
      return txt.includes('(') || txt === val;
    });
    let target = candidates.find(el => el.innerText.replace(/\(\d+\)/g, '').replace(/实证应用|/g, '').replace(/\s+/g, '').trim() === val.replace(/\s+/g, ''));
    if (!target) target = candidates.find(el => el.innerText.includes(val));
    if (!target) {
      return { ok: false, reason: "未在维度中匹配到值: " + val, available: [...new Set(candidates.map(e => e.innerText.replace(/\s+/g, ' ').trim()))].slice(0, 12) };
    }
    target.scrollIntoView({ block: 'center' });
    target.click();
    return { ok: true, matched: target.innerText.replace(/\s+/g, ' ').trim() };
  }, { idx: treeIdx, val: value });
  if (clickRes.ok) await humanWait(page, 2400, 3600);
  return { dim, value, ...clickRes };
}

async function applySort(page, sortMode, isAdvanced) {
  if (!sortMode) return { applied: false };
  const labelMap = {
    "relevance": ["综合推荐", "相关度", "按相关度"],
    "date-desc": ["↓ 审结日期", "审结日期降序", "↓ 公布日期", "公布日期降序", "最新"],
    "date-asc": ["↑ 审结日期", "审结日期升序", "↑ 公布日期", "公布日期升序"],
  };
  const targets = labelMap[sortMode];
  if (!targets) return { applied: false, reason: "未知排序模式: " + sortMode };

  if (isAdvanced) {
    const res = await page.evaluate(async (labels) => {
      const trigger = [...document.querySelectorAll('.el-dropdown-link, span, a')].find(el => /排序：/.test(el.innerText.trim()) && el.offsetParent !== null);
      if (!trigger) return { applied: false, reason: "未找到高级检索排序下拉按钮" };
      trigger.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      trigger.click();
      await new Promise(r => setTimeout(r, 450));
      const ctrlId = trigger.getAttribute('aria-controls');
      const targetMenu = ctrlId ? document.getElementById(ctrlId) : null;
      const menus = targetMenu ? [targetMenu] : [...document.querySelectorAll('.el-dropdown-menu')].filter(m => m.offsetParent !== null || getComputedStyle(m).display !== 'none');
      const items = menus.flatMap(m => [...m.querySelectorAll('.el-dropdown-menu__item, li')]);
      const match = items.find(it => labels.some(lb => it.innerText.includes(lb)));
      if (!match) return { applied: false, reason: "未找到排序项", available: items.map(i => i.innerText.trim()) };
      match.click();
      return { applied: true, matched: match.innerText.trim() };
    }, targets);
    if (res.applied) await page.waitForTimeout(2200);
    return res;
  }
  const res = await page.evaluate(({ mode, labels }) => {
    const sortBox = document.querySelector('.sort');
    if (sortBox) {
      const items = [...sortBox.querySelectorAll('.item')];
      if (mode === 'date-desc' || mode === 'date-asc') {
        const dateItem = items.find(it => /日期/.test(it.innerText || ''));
        if (dateItem) {
          const isCurrent = dateItem.classList.contains('current');
          const em = dateItem.querySelector('em');
          if (mode === 'date-desc') {
            if (isCurrent && em?.classList.contains('down')) {
              return { applied: true, already: true, matched: (dateItem.innerText || '').trim() + ' (降序)' };
            }
            const arrow = dateItem.querySelector('i.arrow-bottom, i[order_index="0"]') || dateItem.querySelector('.t') || dateItem;
            arrow.click();
            return { applied: true, matched: (dateItem.innerText || '').trim() + ' (降序)' };
          }
          if (mode === 'date-asc') {
            if (isCurrent && em?.classList.contains('up')) {
              return { applied: true, already: true, matched: (dateItem.innerText || '').trim() + ' (升序)' };
            }
            const arrow = dateItem.querySelector('i.arrow-top, i[order_index="1"]') || dateItem.querySelector('.t') || dateItem;
            arrow.click();
            return { applied: true, matched: (dateItem.innerText || '').trim() + ' (升序)' };
          }
        }
      } else if (mode === 'relevance') {
        const relItem = items.find(it => /综合推荐|相关度/.test(it.innerText || ''));
        if (relItem) {
          const target = relItem.querySelector('i[order_index="2"], .t') || relItem;
          target.click();
          return { applied: true, matched: (relItem.innerText || '').trim() };
        }
      }
    }
    const links = [...document.querySelectorAll('.sort a, .order a, [class*="sort"] a, [class*="sort"] span, li a')].filter(e => e.offsetParent !== null);
    const match = links.find(a => labels.some(lb => a.innerText.includes(lb)));
    if (!match) return { applied: false, reason: "未找到普通检索排序控件" };
    match.click();
    return { applied: true, matched: match.innerText.trim() };
  }, { mode: sortMode, labels: targets });
  if (res.applied && !res.already) await page.waitForTimeout(2200);
  return res;
}

async function gotoResultPage(page, pageNum) {
  if (!pageNum || pageNum <= 1) return { paged: true, actualPage: 1 };
  const beforeFirst = await page.evaluate(() => {
    const a = document.querySelector('a[href*="/pfnl/"], a[href*="/chl/"]');
    return a?.innerText?.trim() || "";
  });
  const ok = await page.evaluate((num) => {
    const pagerLinks = [...document.querySelectorAll('.el-pager li, .pagination a, .page a, [class*="page"] a, [class*="pager"] li')]
      .filter(el => el.innerText.trim() === String(num) && el.offsetParent !== null);
    if (pagerLinks.length > 0) { pagerLinks[0].click(); return { paged: true, method: "click-number" }; }
    const jumpInput = document.querySelector('.el-pagination__editor input, input[class*="page"], #txtPageIndex');
    if (jumpInput) {
      jumpInput.value = String(num);
      jumpInput.dispatchEvent(new Event('input', { bubbles: true }));
      jumpInput.dispatchEvent(new Event('change', { bubbles: true }));
      jumpInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      return { paged: true, method: "jump-input" };
    }
    return { paged: false, reason: "未找到翻页控件" };
  }, pageNum);
  if (ok.paged) {
    await page.waitForTimeout(2600);
    const verify = await page.evaluate(() => {
      const curEl = document.querySelector('.el-pager li.active, .pagination .active, .page .current, .page .cur');
      const m = (curEl?.innerText || "").match(/\d+/);
      const actualPage = m ? Number(m[0]) : null;
      const firstTitle = document.querySelector('a[href*="/pfnl/"], a[href*="/chl/"]')?.innerText?.trim() || "";
      return { actualPage, firstTitle };
    });
    ok.actualPage = verify.actualPage;
    if (verify.actualPage !== null && verify.actualPage !== pageNum) {
      ok.paged = false;
      ok.reason = "翻页后激活页码为 " + verify.actualPage + "，未到达目标页 " + pageNum;
    } else if (beforeFirst && verify.firstTitle && beforeFirst === verify.firstTitle) {
      ok.paged = false;
      ok.reason = "翻页后结果列表首条未刷新，可能仍停留在上一页数据";
    }
  }
  return ok;
}

async function extractResultRows(page, db, limit) {
  const linkPattern = db === "law" ? "/chl/" : "/pfnl/";
  return await page.evaluate(({ linkPattern, limit }) => {
    const totalNodes = [...document.querySelectorAll('.total-num, .result-count, .el-pagination__total, .count, .search-result-count, .list-title span, #totalCount, .total, .search-num, .case-num')];
    const totalMatchNode = totalNodes.find(el => el.offsetParent !== null && /共\s*[\d,]+\s*[篇条]/.test(el.innerText || ''));
    let totalText = totalMatchNode?.innerText?.replace(/\s+/g, ' ').trim() || null;
    if (!totalText) {
      const m = (document.body?.innerText || "").match(/共\s*[\d,]+\s*[篇条]/);
      if (m) totalText = m[0].replace(/\s+/g, '');
    }
    if (!totalText) {
      totalText = totalNodes.find(el => el.offsetParent !== null && /\d/.test(el.innerText || ''))?.innerText?.replace(/\s+/g, ' ').trim() || null;
    }
    const seen = new Set();
    const rows = [];
    const detailPathRe = linkPattern === "/chl/" ? /\/chl\/[a-z0-9]+\.html/i : /\/pfnl\/[a-z0-9]+\.html/i;
    const anchors = [...document.querySelectorAll('a[href*="' + linkPattern + '"]')].filter(a => a.offsetParent !== null);
    for (const a of anchors) {
      const href = a.href;
      if (/\/apps\/knowledge-graph\//i.test(href) || !detailPathRe.test(href)) continue;
      const baseHref = href.split('?')[0];
      if (seen.has(baseHref)) continue;
      const title = a.innerText.replace(/\s+/g, ' ').trim();
      if (!title || title.length < 3 || /^(查看|详情|展开|更多|法规图谱|法宝联想)$/.test(title)) continue;
      seen.add(baseHref);
      const container = a.closest('tr, li, .list-item, .result-item, .block, .item, .list-wrap > div') || a.parentElement?.parentElement;
      const metaRaw = (container?.innerText || "").replace(/\s+/g, ' ').trim();
      const caseNoMatch = metaRaw.match(/[（(]\d{4}[）)][^/\s]{2,25}号/);
      const dateMatch = metaRaw.match(/\d{4}[.\-/]\d{2}[.\-/]\d{2}/);
      const gradeMatch = metaRaw.match(/(指导性案例|参考案例|公报案例|典型案例|参阅案例|评析案例|优秀案例|经典案例|应用案例|法宝推荐|普通案例)/);
      rows.push({
        index: rows.length + 1,
        title,
        href: baseHref,
        fullHref: href,
        caseNo: caseNoMatch ? caseNoMatch[0] : null,
        date: dateMatch ? dateMatch[0] : null,
        grade: gradeMatch ? gradeMatch[1] : null,
        snippet: metaRaw.slice(0, 320),
      });
      if (rows.length >= limit) break;
    }
    return { url: location.href, totalText, count: rows.length, rows };
  }, { linkPattern, limit });
}
`;

function runPkulaw(jsBody, payload, { onChildSpawn = null } = {}) {
  return runEgoScript(jsBody, payload, { extraHelpers: PKULAW_HELPERS, site: "pkulaw", onChildSpawn });
}

async function main() {
  const { cmd, opts } = parseCliArgs(process.argv, USAGE, {
    multiFlags: ["filter", "url"],
    boolFlags: [
      "keep-space",
      "no-start",
      "ignore-cooldown",
      "no-throttle",
      "allow-external-space",
      "overwrite",
      "allow-partial",
      "help",
    ],
  });

  if (cmd === "doctor") {
    const doc = await runDoctor("pkulaw-search");
    doc.zoteroMcp.runtime = await probeZoteroLocalApi(1200);
    doc.yuandianFallback = resolveYuandianToken({ includeSecret: false });
    doc.rateLimitGuard = getRateGuardStatus("pkulaw");
    console.log(JSON.stringify(doc, null, 2));
    if (!doc.ok) process.exitCode = 1;
    return;
  }

  if (cmd === "clear-cooldown") {
    const res = clearSiteCooldown("pkulaw", { scope: "all" });
    console.log(JSON.stringify({ ok: true, ...res, status: getRateGuardStatus("pkulaw") }, null, 2));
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

  const spaceId = parseIntOpt(opts["space-id"], null, "space-id");
  const keepSpace = parseBool(opts["keep-space"], false);
  const allowExternalSpace = parseBool(opts["allow-external-space"], false);
  const allowPartial = parseBool(opts["allow-partial"], false);
  const overwrite = parseBool(opts.overwrite, false);
  const timeout = parseIntOpt(opts.timeout, 30000, "timeout");
  const ignoreCooldown = parseBool(opts["ignore-cooldown"], false);
  const noThrottle = parseBool(opts["no-throttle"], false);
  const guardedCommands = new Set(["search", "advanced", "detail", "download"]);
  let guard = null;
  let result;

  if (guardedCommands.has(cmd)) {
    guard = await acquireSiteRateGuard("pkulaw", {
      minGapMs: 3500,
      maxGapMs: 6500,
      burstThreshold: 10,
      burstMinGapMs: 6500,
      burstMaxGapMs: 10500,
      ignoreCooldown,
      noThrottle,
    });
    if (!guard.allowed) {
      const yd = resolveYuandianToken({ includeSecret: false });
      const blocked = {
        ok: false,
        rateLimited: !!guard.inCooldown,
        lockTimeout: !!guard.lockTimeout,
        cooldownRemainingSec: guard.cooldownRemainingSec || 0,
        recentRequests10m: guard.recentRequests10m || 0,
        actionRequired: guard.inCooldown ? "FALLBACK_TO_YUANDIAN" : "WAIT_OR_FALLBACK_TO_YUANDIAN",
        fallbackRecommended: "yuandian",
        yuandianFallback: yd,
        message: guard.inCooldown
          ? `北大法宝当前处于防限流冷却期（剩余约 ${guard.cooldownRemainingSec} 秒；原因：${guard.cooldownReason}）。请勿继续撞墙重试，建议立即回退至元典智库（yuandian.mjs 或原生 yuandian MCP）。若确认已恢复，可加 --ignore-cooldown 或执行 clear-cooldown。`
          : `北大法宝单并发保护：${guard.cooldownReason}。请串行检索或回退元典智库。`,
      };
      console.log(JSON.stringify(blocked, null, 2));
      process.exitCode = 1;
      return;
    }
  }

  try {

  if (cmd === "close") {
    result = await closeTaskSpaceById(spaceId, { site: "pkulaw", allowExternalSpace });
  } else if (cmd === "login-check") {
    const targetUrl = opts.db === "law" ? "https://www.pkulaw.com/law" : "https://www.pkulaw.com/case";
    result = await runPkulaw(
      String.raw`
        const { task, page, owned } = await openSpace(PAYLOAD.spaceId, "北大法宝检索");
        await page.goto(PAYLOAD.targetUrl, { timeout: PAYLOAD.timeout });
        await waitForDomReady(page, PAYLOAD.timeout);
        await installHttpStatusProbe(page);
        await page.waitForTimeout(2000);
        const auth = await detectAuthAndCaptcha(page);
        if (auth.rateLimited) {
          await finishActiveTask();
          emitResult({
            ok: false,
            spaceId: task.spaceId,
            spaceKept: PAYLOAD.keepSpace || !owned,
            ...auth,
            actionRequired: "FALLBACK_TO_YUANDIAN",
            fallbackRecommended: "yuandian",
            message: "检查登录态时命中北大法宝限流风控（" + (auth.rateLimitSignal || "访问过于频繁") + "），建议立即切换元典智库回退。",
          });
        } else if (!auth.loggedIn || auth.captchaRequired) {
          if (!auth.loggedIn && !auth.onLoginPage && !auth.captchaRequired) {
            const loginHref = await page.evaluate(() => {
              const a = [...document.querySelectorAll('a')].find(el => /^(登录|立即登录|请登录)$/.test(el.innerText.trim()) && el.offsetParent !== null);
              return a?.href || null;
            });
            if (loginHref && loginHref.startsWith("http")) {
              await page.goto(loginHref, { timeout: PAYLOAD.timeout });
              await page.waitForTimeout(1500);
            } else {
              await page.evaluate(() => {
                const a = [...document.querySelectorAll('a, span, button')].find(el => /^(登录|立即登录|请登录)$/.test(el.innerText.trim()) && el.offsetParent !== null);
                a?.click();
              });
              await page.waitForTimeout(1500);
            }
          }
          await task.handOff();
          emitResult({
            ok: true,
            spaceId: task.spaceId,
            ...auth,
            actionRequired: auth.captchaRequired ? "USER_SOLVE_CAPTCHA" : "USER_MANUAL_LOGIN",
            message: auth.captchaRequired
              ? "检测到北大法宝人机验证，请在浏览器窗口中手动完成验证后告知继续。"
              : "当前尚未登录北大法宝。已打开登录页面并移交浏览器控制权，请手动完成登录（支持账号密码、微信扫码或 CARSI 高校机构认证）后告知继续。",
          });
        } else {
          const fin = await finishActiveTask();
          emitResult({
            ok: true,
            spaceId: task.spaceId,
            spaceKept: !fin.closed,
            ...auth,
            message: "北大法宝已处于登录状态" + (auth.account ? "（账号：" + auth.account + "）" : ""),
          });
        }
      `,
      { spaceId, targetUrl, timeout, keepSpace, allowExternalSpace },
    );
    if (result?.rateLimited) {
      recordSiteCooldown("pkulaw", { rateLimited: true, reason: result.rateLimitSignal || result.message });
    } else if (result?.captchaRequired) {
      recordSiteCooldown("pkulaw", { captchaRequired: true, reason: result.message });
    }
  } else if (cmd === "wait-login") {
    if (spaceId === null) throw new Error("wait-login 命令需要传入 --space-id <N>");
    result = await runPkulaw(
      String.raw`
        const { task, page } = await openSpace(PAYLOAD.spaceId, "北大法宝检索");
        await page.waitForTimeout(1000);
        await installHttpStatusProbe(page);
        let auth = await detectAuthAndCaptcha(page);
        if (!auth.loggedIn && !auth.captchaRequired && !auth.rateLimited) {
          await page.goto("https://www.pkulaw.com/case", { timeout: PAYLOAD.timeout });
          await waitForDomReady(page, PAYLOAD.timeout);
          await installHttpStatusProbe(page);
          await page.waitForTimeout(2000);
          auth = await detectAuthAndCaptcha(page);
        }
        const verified = auth.loggedIn && !auth.captchaRequired && !auth.rateLimited;
        if (!verified && !auth.rateLimited) await task.handOff();
        emitResult({
          ok: verified,
          spaceId: task.spaceId,
          spaceKept: true,
          ...auth,
          actionRequired: verified ? undefined : (auth.rateLimited ? "FALLBACK_TO_YUANDIAN" : auth.captchaRequired ? "USER_SOLVE_CAPTCHA" : "USER_MANUAL_LOGIN"),
          fallbackRecommended: auth.rateLimited ? "yuandian" : undefined,
          message: verified
            ? "登录态核验通过" + (auth.account ? "（账号：" + auth.account + "）" : "")
            : (auth.rateLimited
              ? "北大法宝触发限流风控（" + (auth.rateLimitSignal || "访问过于频繁") + "），建议立即切换元典智库回退检索。"
              : auth.captchaRequired
                ? "检测到人机验证，已重新移交浏览器控制权，请用户手动完成后告知继续。"
                : "仍未检测到登录态，已重新移交浏览器控制权，请确认已完成登录后告知继续。"),
        });
      `,
      { spaceId, timeout, allowExternalSpace },
    );
    if (result?.rateLimited) {
      recordSiteCooldown("pkulaw", { rateLimited: true, reason: result.rateLimitSignal || result.message });
    } else if (result?.ok) {
      clearSiteCooldown("pkulaw", { scope: "captcha" });
    }
  } else if (cmd === "search") {
    const db = opts.db || "case";
    const q = opts.q || "";
    const filters = parseFilters(opts.filter);
    const sort = opts.sort || null;
    const pageNum = parseIntOpt(opts.page, 1, "page");
    const limit = parseIntOpt(opts.limit, 20, "limit");
    const entryUrl = db === "law" ? "https://www.pkulaw.com/law" : "https://www.pkulaw.com/case";

    result = await runPkulaw(
      String.raw`
        const { task, page, owned } = await openSpace(PAYLOAD.spaceId, "北大法宝检索");
        await page.goto(PAYLOAD.entryUrl, { timeout: PAYLOAD.timeout });
        await waitForDomReady(page, PAYLOAD.timeout);
        await installHttpStatusProbe(page);
        await humanWait(page, 1600, 2600);
        const auth = await detectAuthAndCaptcha(page);
        if (!auth.loggedIn || auth.captchaRequired || auth.rateLimited) {
          if (!auth.rateLimited) await task.handOff();
          else await finishActiveTask();
          emitResult({
            ok: false,
            spaceId: task.spaceId,
            spaceKept: auth.rateLimited ? (PAYLOAD.keepSpace || !owned) : true,
            ...auth,
            actionRequired: auth.rateLimited ? "FALLBACK_TO_YUANDIAN" : auth.captchaRequired ? "USER_SOLVE_CAPTCHA" : "USER_MANUAL_LOGIN",
            fallbackRecommended: auth.rateLimited || auth.captchaRequired ? "yuandian" : undefined,
            message: auth.rateLimited
              ? "北大法宝触发限流风控（" + (auth.rateLimitSignal || "访问过于频繁") + "），已停止继续请求并进入冷却期，请立即回退至元典智库。"
              : auth.captchaRequired
                ? "触发人机验证，请用户手动完成后继续，或直接回退至元典智库。"
                : "未登录北大法宝，请用户在浏览器中手动登录后继续，或回退至元典智库。",
          });
        } else {
          if (PAYLOAD.q) {
            const inputSel = 'input[placeholder="请输入检索内容"], input#txtSearch, input.search-input';
            await page.waitForSelector(inputSel, { state: "visible", timeout: 15000 });
            await humanType(page, inputSel, PAYLOAD.q);
            const clicked = await page.evaluate(() => {
              const btns = [...document.querySelectorAll('a, button, input[type="button"]')].filter(el => {
                const t = (el.innerText || el.value || "").trim();
                return /^(检索|搜索)$/.test(t) && el.offsetParent !== null;
              });
              if (btns.length > 0) { btns[0].click(); return true; }
              return false;
            });
            if (!clicked) await page.press(inputSel, "Enter");
            await humanWait(page, 3200, 4600);
          }
          const filterLogs = [];
          const failedFilters = [];
          for (const f of PAYLOAD.filters) {
            const fl = await applyCaseOrLawFacet(page, f.dim, f.value, false, PAYLOAD.db);
            filterLogs.push(fl);
            if (!fl.ok) failedFilters.push({ stage: "filter", ...fl });
          }
          const sortRes = await applySort(page, PAYLOAD.sort, false);
          if (PAYLOAD.sort && !sortRes.applied) failedFilters.push({ stage: "sort", requested: PAYLOAD.sort, ...sortRes });
          const pageRes = await gotoResultPage(page, PAYLOAD.pageNum);
          if (PAYLOAD.pageNum > 1 && !pageRes.paged) failedFilters.push({ stage: "page", requested: PAYLOAD.pageNum, ...pageRes });
          await humanReadScroll(page, 1);
          const afterAuth = await detectAuthAndCaptcha(page);
          const data = await extractResultRows(page, PAYLOAD.db, PAYLOAD.limit);
          let closedNow = false;
          if (afterAuth.captchaRequired || afterAuth.onLoginPage) await task.handOff();
          else { const fin = await finishActiveTask(); closedNow = !!fin.closed; }
          const incomplete = failedFilters.length > 0;
          emitResult({
            ok: !afterAuth.captchaRequired && !afterAuth.rateLimited && !afterAuth.onLoginPage && !incomplete,
            incomplete,
            failedFilters: incomplete ? failedFilters : undefined,
            spaceId: task.spaceId,
            spaceKept: !closedNow,
            account: auth.account,
            captchaRequired: afterAuth.captchaRequired,
            rateLimited: afterAuth.rateLimited,
            rateLimitSignal: afterAuth.rateLimitSignal,
            actionRequired: afterAuth.rateLimited
              ? "FALLBACK_TO_YUANDIAN"
              : afterAuth.captchaRequired
                ? "USER_SOLVE_CAPTCHA"
                : afterAuth.onLoginPage
                  ? "USER_MANUAL_LOGIN"
                  : (incomplete ? "FILTER_OR_PAGE_FAILED" : undefined),
            fallbackRecommended: afterAuth.rateLimited || afterAuth.captchaRequired ? "yuandian" : undefined,
            message: afterAuth.rateLimited
              ? "检索过程中触发北大法宝限流风控（" + (afterAuth.rateLimitSignal || "访问过于频繁") + "），请立即回退至元典智库。"
              : afterAuth.captchaRequired
                ? "检索过程中触发人机验证，已移交控制权，请用户手动完成后继续，或回退至元典智库。"
                : (incomplete ? "部分筛选条件、排序或翻页未生效，已拒绝标记为完整结果，请核对 failedFilters。" : undefined),
            query: { db: PAYLOAD.db, q: PAYLOAD.q, filters: PAYLOAD.filters, sort: PAYLOAD.sort, page: PAYLOAD.pageNum },
            filterLogs,
            sortRes,
            pageRes,
            ...data,
          });
        }
      `,
      { spaceId, keepSpace, allowExternalSpace, timeout, db, q, filters, sort, pageNum, limit, entryUrl },
      { onChildSpawn: (pid) => guard?.setChildPid(pid) },
    );
  } else if (cmd === "advanced") {
    const db = opts.db || "case";
    const entryUrl = db === "law" ? "https://www.pkulaw.com/advanced/law/chl" : "https://www.pkulaw.com/advanced/case/pfnl";
    const filters = parseFilters(opts.filter);
    const sort = opts.sort || null;
    const pageNum = parseIntOpt(opts.page, 1, "page");
    const limit = parseIntOpt(opts.limit, 20, "limit");
    const advParams = {
      title: opts.title || "", title2: opts.title2 || "", titleOp: opts["title-op"] || "并且",
      fulltext: opts.fulltext || "", fulltext2: opts.fulltext2 || "", fulltextOp: opts["fulltext-op"] || "并且",
      section: opts.section || "不限", proximity: opts.proximity || "同篇", distance: opts.distance ? String(opts.distance) : "",
      caseNo: opts["case-no"] || "", caseNo2: opts["case-no2"] || "", caseNoOp: opts["case-no-op"] || "并且",
      gist: opts.gist || "", gist2: opts.gist2 || "", gistOp: opts["gist-op"] || "并且",
      party: opts.party || "", party2: opts.party2 || "", partyOp: opts["party-op"] || "并且",
    };

    result = await runPkulaw(
      String.raw`
        const { task, page, owned } = await openSpace(PAYLOAD.spaceId, "北大法宝检索");
        await page.goto(PAYLOAD.entryUrl, { timeout: PAYLOAD.timeout });
        await waitForDomReady(page, PAYLOAD.timeout);
        await installHttpStatusProbe(page);
        await humanWait(page, 1800, 2900);
        const auth = await detectAuthAndCaptcha(page);
        if (!auth.loggedIn || auth.captchaRequired || auth.rateLimited) {
          if (!auth.rateLimited) await task.handOff();
          else await finishActiveTask();
          emitResult({
            ok: false,
            spaceId: task.spaceId,
            spaceKept: auth.rateLimited ? (PAYLOAD.keepSpace || !owned) : true,
            ...auth,
            actionRequired: auth.rateLimited ? "FALLBACK_TO_YUANDIAN" : auth.captchaRequired ? "USER_SOLVE_CAPTCHA" : "USER_MANUAL_LOGIN",
            fallbackRecommended: auth.rateLimited || auth.captchaRequired ? "yuandian" : undefined,
            message: auth.rateLimited
              ? "北大法宝触发限流风控（" + (auth.rateLimitSignal || "访问过于频繁") + "），请立即回退至元典智库。"
              : auth.captchaRequired
                ? "触发人机验证，请用户手动完成后继续，或回退至元典智库。"
                : "未登录北大法宝，请用户在浏览器中手动登录后继续，或回退至元典智库。",
          });
        } else {
          await page.waitForSelector('input[name="FullText"], input[name="Title"]', { state: "visible", timeout: 15000 });
          async function pickElDropdown(locatorSpec, targetLabel) {
            return await page.evaluate(async ({ spec, label }) => {
              const form = document.querySelector('.adv-form-wrap') || document.body;
              const inputs = [...form.querySelectorAll('input')];
              let inp = typeof spec === 'number' ? inputs[spec] : inputs.find(i => i.readOnly && i.value === spec?.byValue);
              if (!inp) return { ok: false, reason: "未找到下拉框控件: " + JSON.stringify(spec) };
              if (inp.value === label) return { ok: true, already: true };
              inp.scrollIntoView({ block: 'center' });
              inp.click();
              await new Promise(r => setTimeout(r, 450));
              const popups = [...document.querySelectorAll('.el-select-dropdown')].filter(d => {
                const st = getComputedStyle(d);
                return st.display !== 'none' && st.visibility !== 'hidden' && d.offsetParent !== null;
              });
              popups.sort((a, b) => (parseInt(getComputedStyle(b).zIndex) || 0) - (parseInt(getComputedStyle(a).zIndex) || 0));
              let items = [];
              for (const p of popups) {
                const curItems = [...p.querySelectorAll('.el-select-dropdown__item')];
                const match = curItems.find(it => it.innerText.replace(/\s+/g, '').includes(label.replace(/\s+/g, '')));
                if (match) { match.click(); await new Promise(r => setTimeout(r, 300)); return { ok: true, selected: match.innerText.trim() }; }
                items.push(...curItems.map(x => x.innerText.trim()));
              }
              document.body.click();
              return { ok: false, reason: "未找到下拉选项: " + label, available: [...new Set(items)] };
            }, { spec: locatorSpec, label: targetLabel });
          }
          async function pickFieldOpDropdown(nameAttr, targetLabel) {
            return await page.evaluate(async ({ nameAttr, label }) => {
              const firstInp = document.querySelector('input[name="' + nameAttr + '"]');
              const row = firstInp?.closest('.col-form, .box, .list, .el-form-item') || firstInp?.parentElement?.parentElement?.parentElement;
              if (!row) return { ok: false, reason: "未找到字段行容器: " + nameAttr };
              const opInp = [...row.querySelectorAll('input[readonly]')].find(i => /^(并且|或者|不含)$/.test(i.value));
              if (!opInp) return { ok: false, reason: "未找到逻辑关系下拉框: " + nameAttr };
              if (opInp.value === label) return { ok: true, already: true };
              opInp.scrollIntoView({ block: 'center' });
              opInp.click();
              await new Promise(r => setTimeout(r, 450));
              const popups = [...document.querySelectorAll('.el-select-dropdown')].filter(d => {
                const st = getComputedStyle(d);
                return st.display !== 'none' && st.visibility !== 'hidden' && d.offsetParent !== null;
              });
              popups.sort((a, b) => (parseInt(getComputedStyle(b).zIndex) || 0) - (parseInt(getComputedStyle(a).zIndex) || 0));
              for (const p of popups) {
                const match = [...p.querySelectorAll('.el-select-dropdown__item')].find(it => it.innerText.replace(/\s+/g, '').includes(label.replace(/\s+/g, '')));
                if (match) { match.click(); await new Promise(r => setTimeout(r, 300)); return { ok: true, selected: match.innerText.trim() }; }
              }
              document.body.click();
              return { ok: false, reason: "未找到逻辑词选项: " + label };
            }, { nameAttr, label: targetLabel });
          }

          const p = PAYLOAD.advParams;
          const fieldLogs = [];
          async function fillPair(nameAttr, v1, v2, op) {
            if (v1) { await humanType(page, 'input[name="' + nameAttr + '"] >> nth=0', v1); fieldLogs.push({ field: nameAttr + "[0]", val: v1 }); }
            if (v2) {
              if (op && op !== "并且") fieldLogs.push({ field: nameAttr + ".op", ...(await pickFieldOpDropdown(nameAttr, op)) });
              await humanType(page, 'input[name="' + nameAttr + '"] >> nth=1', v2);
              fieldLogs.push({ field: nameAttr + "[1]", val: v2 });
            }
          }

          if (PAYLOAD.db === "case") {
            await fillPair("Title", p.title, p.title2, p.titleOp);
            if (p.section && p.section !== "不限") fieldLogs.push({ field: "FullText.section", ...(await pickElDropdown({ byValue: "不限" }, p.section)) });
            await fillPair("FullText", p.fulltext, p.fulltext2, p.fulltextOp);
            if (p.proximity && p.proximity !== "同篇") {
              if (p.section && p.section !== "不限") {
                fieldLogs.push({ field: "FullText.proximity", ok: true, skipped: true, reason: "已限定特定段落（" + p.section + "），法宝界面仅在段落为“不限”时提供词距选项" });
              } else {
                fieldLogs.push({ field: "FullText.proximity", ...(await pickElDropdown({ byValue: "同篇" }, p.proximity)) });
                if (p.proximity === "间隔" && p.distance) {
                  await page.evaluate((dist) => {
                    const numInp = document.querySelector('.adv-form-wrap input[type="number"]');
                    if (numInp) { numInp.value = dist; numInp.dispatchEvent(new Event('input', { bubbles: true })); numInp.dispatchEvent(new Event('change', { bubbles: true })); }
                  }, p.distance);
                  fieldLogs.push({ field: "FullText.distance", val: p.distance });
                }
              }
            }
            await fillPair("CaseFlag", p.caseNo, p.caseNo2, p.caseNoOp);
            await fillPair("CaseGist", p.gist, p.gist2, p.gistOp);
            await fillPair("Party", p.party, p.party2, p.partyOp);
          } else {
            await fillPair("Title", p.title, p.title2, p.titleOp);
            await fillPair("FullText", p.fulltext, p.fulltext2, p.fulltextOp);
          }

          await humanWait(page, 400, 900);
          await page.click('button.function-btn.el-button--primary', { label: "submit advanced search" });
          await humanWait(page, 3200, 4800);
          const filterLogs = [];
          const failedFilters = [];
          for (const fl of fieldLogs) {
            if (fl.ok === false) failedFilters.push({ stage: "field", ...fl });
          }
          for (const f of PAYLOAD.filters) {
            const fl = await applyCaseOrLawFacet(page, f.dim, f.value, true, PAYLOAD.db);
            filterLogs.push(fl);
            if (!fl.ok) failedFilters.push({ stage: "filter", ...fl });
          }
          const sortRes = await applySort(page, PAYLOAD.sort, true);
          if (PAYLOAD.sort && !sortRes.applied) failedFilters.push({ stage: "sort", requested: PAYLOAD.sort, ...sortRes });
          const pageRes = await gotoResultPage(page, PAYLOAD.pageNum);
          if (PAYLOAD.pageNum > 1 && !pageRes.paged) failedFilters.push({ stage: "page", requested: PAYLOAD.pageNum, ...pageRes });
          await humanReadScroll(page, 1);
          const afterAuth = await detectAuthAndCaptcha(page);
          const data = await extractResultRows(page, PAYLOAD.db, PAYLOAD.limit);
          let closedNow = false;
          if (afterAuth.captchaRequired || afterAuth.onLoginPage) await task.handOff();
          else { const fin = await finishActiveTask(); closedNow = !!fin.closed; }
          const incomplete = failedFilters.length > 0;
          emitResult({
            ok: !afterAuth.captchaRequired && !afterAuth.rateLimited && !afterAuth.onLoginPage && !incomplete,
            incomplete,
            failedFilters: incomplete ? failedFilters : undefined,
            spaceId: task.spaceId,
            spaceKept: !closedNow,
            account: auth.account,
            captchaRequired: afterAuth.captchaRequired,
            rateLimited: afterAuth.rateLimited,
            rateLimitSignal: afterAuth.rateLimitSignal,
            actionRequired: afterAuth.rateLimited
              ? "FALLBACK_TO_YUANDIAN"
              : afterAuth.captchaRequired
                ? "USER_SOLVE_CAPTCHA"
                : afterAuth.onLoginPage
                  ? "USER_MANUAL_LOGIN"
                  : (incomplete ? "FILTER_OR_PAGE_FAILED" : undefined),
            fallbackRecommended: afterAuth.rateLimited || afterAuth.captchaRequired ? "yuandian" : undefined,
            message: afterAuth.rateLimited
              ? "高级检索过程中触发北大法宝限流风控（" + (afterAuth.rateLimitSignal || "访问过于频繁") + "），请立即回退至元典智库。"
              : afterAuth.captchaRequired
                ? "高级检索过程中触发人机验证，已移交控制权，请用户手动完成后继续，或回退至元典智库。"
                : (incomplete ? "部分高级检索字段、筛选条件、排序或翻页未生效，已标记为不完整，请核对 failedFilters。" : undefined),
            fieldLogs,
            filterLogs,
            sortRes,
            pageRes,
            ...data,
          });
        }
      `,
      { spaceId, keepSpace, allowExternalSpace, timeout, db, entryUrl, advParams, filters, sort, pageNum, limit },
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
    const urls = loaded.targets.map((t) => t.url);
    if (urls.length === 0) throw new Error("detail 命令需要至少一个 --url 或 --urls-file");
    const rawDelay = parseIntOpt(opts.delay, 4000, "delay");
    const delay = noThrottle ? rawDelay : Math.max(2000, rawDelay);
    result = await runPkulaw(
      String.raw`
        const { task, page } = await openSpace(PAYLOAD.spaceId, "北大法宝检索");
        const items = [];
        let stoppedForAuth = null;
        for (let i = 0; i < PAYLOAD.urls.length; i++) {
          const u = PAYLOAD.urls[i];
          if (i > 0) {
            const jitterLo = Math.round(PAYLOAD.delay * 0.75);
            const jitterHi = Math.round(PAYLOAD.delay * 1.35);
            await humanWait(page, jitterLo, jitterHi);
            if (i % 5 === 0) {
              await humanWait(page, 6000, 10000);
            }
          }
          await page.goto(u, { timeout: PAYLOAD.timeout });
          await waitForDomReady(page, PAYLOAD.timeout);
          await installHttpStatusProbe(page);
          await humanWait(page, 1500, 2600);
          await humanReadScroll(page, 1);
          const auth = await detectAuthAndCaptcha(page);
          if (!auth.loggedIn || auth.captchaRequired || auth.rateLimited) {
            stoppedForAuth = { index: i, url: u, ...auth };
            if (!auth.rateLimited) await task.handOff();
            break;
          }
          const doc = await page.evaluate(() => {
            const titleEl = document.querySelector('h2.title, .title-box h2, .article-title, h1');
            let title = document.title;
            if (titleEl) {
              const clonedTitle = titleEl.cloneNode(true);
              clonedTitle.querySelectorAll('a, button, .btnAudio, .voice').forEach(el => el.remove());
              const cleaned = (clonedTitle.textContent || "").replace(/\s+/g, ' ').trim();
              if (cleaned) title = cleaned;
            }
            const fields = [...document.querySelectorAll('.fields ul li, .base-info li, .info-list li')].map(li => li.innerText.replace(/\s+/g, ' ').trim()).filter(Boolean);
            const fullTextEl = ['#divFullText', '.fulltext', '.article-content', '.content-box']
              .flatMap(sel => [...document.querySelectorAll(sel)])
              .find(el => el.offsetParent !== null && (el.innerText || "").trim().length > 0)
              || document.querySelector('#divFullText, .fulltext, .article-content, .content-box');
            const fullText = (fullTextEl?.innerText || "").trim();
            const hasEditorial = /【裁判要旨】|【评析】|【案例评析】|【法宝评析】|编者按/.test(fullText.slice(0, 1500));
            const fbCodeMatch = (document.body?.innerText || "").match(/CLI\.[A-Z0-9]+\.\d+/i);
            return { url: location.href, pageTitle: document.title, title, fbCode: fbCodeMatch ? fbCodeMatch[0].toUpperCase() : null, hasEditorial, fields, fullTextLength: fullText.length, fullText };
          });
          items.push(doc);
        }
        let closedNow = false;
        if (!stoppedForAuth || stoppedForAuth.rateLimited) {
          const fin = await finishActiveTask();
          closedNow = !!fin.closed;
        }
        emitResult({
          ok: !stoppedForAuth,
          spaceId: task.spaceId,
          spaceKept: !closedNow,
          rateLimited: !!stoppedForAuth?.rateLimited,
          captchaRequired: !!stoppedForAuth?.captchaRequired,
          actionRequired: stoppedForAuth
            ? (stoppedForAuth.rateLimited ? "FALLBACK_TO_YUANDIAN" : stoppedForAuth.captchaRequired ? "USER_SOLVE_CAPTCHA" : "USER_MANUAL_LOGIN")
            : undefined,
          fallbackRecommended: stoppedForAuth?.rateLimited || stoppedForAuth?.captchaRequired ? "yuandian" : undefined,
          batchAdvice: PAYLOAD.urls.length > 10 ? "本次批量详情超过 10 篇，建议单次控制在 5-8 篇以内以降低北大法宝风控风险。" : undefined,
          message: stoppedForAuth
            ? (stoppedForAuth.rateLimited
              ? "抓取详情时触发北大法宝限流风控（" + (stoppedForAuth.rateLimitSignal || "访问过于频繁") + "），已立即中止剩余请求，建议回退元典智库。"
              : stoppedForAuth.captchaRequired
                ? "抓取详情时触发人机验证，已移交控制权，请用户手动完成后继续或回退元典智库。"
                : "登录态失效，已移交控制权，请用户手动登录后继续。")
            : undefined,
          count: items.length,
          stoppedForAuth,
          items,
        });
      `,
      { spaceId, keepSpace, allowExternalSpace, timeout, urls, delay },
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
        result.items = result.items.map((doc) => {
          const parsed = parsePkulawJudgmentSections(doc.fullText);
          const itemOk = Boolean(parsed.fullTextUsable && doc.title);
          return {
            ...doc,
            ...parsed,
            ok: itemOk,
            zoteroPayload: itemOk ? buildPkulawZoteroPayload(doc) : undefined,
          };
        });
        const invalidCount = result.items.filter((x) => !x.ok).length;
        result.invalidCount = invalidCount;
        if (invalidCount > 0 || result.items.length === 0) {
          result.incomplete = true;
          result.ok = false;
        }
      }
    }
    }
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
    const urls = loaded.targets.map((t) => t.url);
    if (urls.length === 0) throw new Error("download 命令需要至少一个 --url 或 --urls-file");
    const format = (opts.format || "word").toLowerCase();
    const formatMap = { word: "#tool-word", wps: "#tool-wps", pdf: "#tool-pdf", txt: "#tool-txt", html: "#tool-hyper", pure: "#tool-pure" };
    const extMap = { word: "doc", wps: "wps", pdf: "pdf", txt: "txt", html: "html", pure: "doc" };
    const radioSel = formatMap[format];
    if (!radioSel) throw new Error(`不支持的下载格式: ${format}（支持 word|wps|pdf|txt|html|pure）`);
    const fallbackExt = extMap[format] || "doc";
    const keepFields = parseBool(opts["keep-fields"], true);
    const keepRelated = parseBool(opts["keep-related"], false);
    const outDir = opts["out-dir"] ? path.resolve(opts["out-dir"]) : null;
    const outFile = opts.out ? path.resolve(opts.out) : null;
    if (!outDir && !outFile) throw new Error("download 命令需要指定 --out-dir <绝对目录> 或 --out <单文件绝对路径>");
    if (urls.length > 1 && outFile && !outDir) throw new Error("多篇下载请使用 --out-dir <绝对目录> 而非 --out");
    if (outFile && urls.length === 1 && !overwrite && fs.existsSync(outFile)) {
      result = {
        ok: false,
        actionRequired: "CONFIRM_OVERWRITE",
        targetPath: outFile,
        error: `目标文件已存在，默认拒绝覆盖以防丢失原件：${outFile}。如确需覆盖请显式传入 --overwrite。`,
      };
    } else {
    const rawDelay = parseIntOpt(opts.delay, 5000, "delay");
    const delay = noThrottle ? rawDelay : Math.max(2500, rawDelay);

    result = await runPkulaw(
      String.raw`
        const fsMod = await import("node:fs/promises");
        const pathMod = await import("node:path");
        const { task, page } = await openSpace(PAYLOAD.spaceId, "北大法宝检索");
        const downloaded = [];
        let stoppedForAuth = null;
        for (let i = 0; i < PAYLOAD.urls.length; i++) {
          const u = PAYLOAD.urls[i];
          if (i > 0) {
            await humanWait(page, Math.round(PAYLOAD.delay * 0.8), Math.round(PAYLOAD.delay * 1.35));
            if (i % 4 === 0) {
              await humanWait(page, 7000, 11000);
            }
          }
          await page.goto(u, { timeout: PAYLOAD.timeout });
          await waitForDomReady(page, PAYLOAD.timeout);
          await installHttpStatusProbe(page);
          await humanWait(page, 1800, 2900);
          const auth = await detectAuthAndCaptcha(page);
          if (!auth.loggedIn || auth.captchaRequired || auth.rateLimited) {
            stoppedForAuth = { index: i, url: u, ...auth };
            if (!auth.rateLimited) await task.handOff();
            break;
          }
          const prepared = await page.evaluate(({ radioSel, keepFields, keepRelated }) => {
            const fullDl = document.querySelector('.fullDownload');
            const dc = document.querySelector('.fullDownload .down-content');
            const radio = document.querySelector(radioSel);
            const btn = document.querySelector('#linkDownload');
            if (!dc || !radio || !btn) return { ok: false, reason: "未找到北大法宝官方下载面板（可能无下载权限或页面未完整加载）" };
            if (fullDl) fullDl.style.zIndex = '2147483647';
            dc.style.display = 'block';
            dc.style.zIndex = '2147483647';
            radio.checked = true;
            radio.dispatchEvent(new Event('change', { bubbles: true }));
            const kf = document.querySelector('#cbkKeepFields');
            if (kf && kf.checked !== keepFields) { kf.checked = keepFields; kf.dispatchEvent(new Event('change', { bubbles: true })); }
            const kr = document.querySelector('#cbkKeepRelatedFile');
            if (kr && kr.checked !== keepRelated) { kr.checked = keepRelated; kr.dispatchEvent(new Event('change', { bubbles: true })); }
            return { ok: true };
          }, { radioSel: PAYLOAD.radioSel, keepFields: PAYLOAD.keepFields, keepRelated: PAYLOAD.keepRelated });
          if (!prepared.ok) { downloaded.push({ url: u, ok: false, error: prepared.reason }); continue; }

          const dlPromise = page.waitForEvent("download", { timeout: 25000 }).catch(e => ({ __err: e.message }));
          await page.evaluate(() => {
            const btn = document.querySelector('#linkDownload');
            if (btn) btn.click();
          });
          const dl = await dlPromise;
          if (!dl || dl.__err) {
            await page.waitForTimeout(1200);
            const afterAuth = await detectAuthAndCaptcha(page);
            const notice = await page.evaluate(() => [...document.querySelectorAll('.layui-layer-content, .el-message__content, .el-message-box__message, .modal-body')].filter(el => el.offsetParent !== null).map(el => el.innerText.trim()).join(" | "));
            downloaded.push({ url: u, ok: false, error: dl?.__err || "未捕获下载事件", notice: notice || null, captchaRequired: afterAuth.captchaRequired, rateLimited: afterAuth.rateLimited });
            if (afterAuth.rateLimited) { stoppedForAuth = { index: i, url: u, ...afterAuth }; break; }
            if (afterAuth.captchaRequired) { stoppedForAuth = { index: i, url: u, ...afterAuth }; await task.handOff(); break; }
            continue;
          }
          const suggested = dl.suggestedFilename() || ("pkulaw_" + (i + 1) + "." + PAYLOAD.fallbackExt);
          const isSingleOut = Boolean(PAYLOAD.outFile && PAYLOAD.urls.length === 1);
          const effectiveDir = isSingleOut ? pathMod.dirname(PAYLOAD.outFile) : PAYLOAD.outDir;
          const safeName = sanitizeFilenameForCrossPlatform(suggested, effectiveDir, PAYLOAD.fallbackExt);
          const targetPath = isSingleOut ? PAYLOAD.outFile : pathMod.join(PAYLOAD.outDir, safeName);
          await fsMod.mkdir(effectiveDir, { recursive: true });
          const tempPath = pathMod.join(effectiveDir, ".lrt_pkulaw_" + process.pid + "_" + Date.now() + "_" + i + ".tmp");
          try {
            await dl.saveAs(tempPath);
            const verify = await verifyDownloadedFile(fsMod, tempPath, PAYLOAD.format);
            if (!verify.ok) {
              await fsMod.unlink(tempPath).catch(() => {});
              downloaded.push({
                url: u,
                ok: false,
                format: PAYLOAD.format,
                suggestedFilename: suggested,
                ...verify,
              });
              continue;
            }
            const committed = await commitTempFileAtomically(fsMod, pathMod, tempPath, targetPath, {
              overwrite: isSingleOut && PAYLOAD.overwrite,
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
              format: PAYLOAD.format,
              suggestedFilename: suggested,
              savedPath: committed.savedPath,
              sizeBytes: verify.sizeBytes,
              detectedType: verify.detectedType,
              formatVerified: verify.formatVerified,
              contentVerified: verify.contentVerified,
              manualCheckRequired: verify.manualCheckRequired || undefined,
            });
          } catch (saveErr) {
            await fsMod.unlink(tempPath).catch(() => {});
            downloaded.push({ url: u, ok: false, error: saveErr?.message || String(saveErr) });
          }
        }
        let closedNow = false;
        if (!stoppedForAuth || stoppedForAuth.rateLimited) {
          const fin = await finishActiveTask();
          closedNow = !!fin.closed;
        }
        emitResult({
          ok: !stoppedForAuth && downloaded.length > 0 && downloaded.every(d => d.ok),
          spaceId: task.spaceId,
          spaceKept: !closedNow,
          rateLimited: !!stoppedForAuth?.rateLimited,
          captchaRequired: !!stoppedForAuth?.captchaRequired,
          actionRequired: stoppedForAuth
            ? (stoppedForAuth.rateLimited ? "FALLBACK_TO_YUANDIAN" : stoppedForAuth.captchaRequired ? "USER_SOLVE_CAPTCHA" : "USER_MANUAL_LOGIN")
            : undefined,
          fallbackRecommended: stoppedForAuth?.rateLimited || stoppedForAuth?.captchaRequired ? "yuandian" : undefined,
          message: stoppedForAuth
            ? (stoppedForAuth.rateLimited
              ? "下载文档时触发北大法宝限流风控（" + (stoppedForAuth.rateLimitSignal || "访问过于频繁") + "），请改用元典智库 case-detail / law-detail --save-dir 导出原文。"
              : stoppedForAuth.captchaRequired
                ? "下载文档时触发人机验证，已移交控制权，请用户手动完成后继续。"
                : "登录态失效，已移交控制权，请用户手动登录后继续。")
            : undefined,
          downloaded,
          stoppedForAuth,
        });
      `,
      { spaceId, keepSpace, allowExternalSpace, overwrite, timeout, urls, format, fallbackExt, radioSel, keepFields, keepRelated, outDir, outFile, delay },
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
    const rateLimited = !!(result?.rateLimited || result?.stoppedForAuth?.rateLimited);
    const captchaRequired = !!(result?.captchaRequired || result?.stoppedForAuth?.captchaRequired);
    guard.release({
      rateLimited,
      captchaRequired,
      reason: result?.rateLimitSignal || result?.stoppedForAuth?.rateLimitSignal || result?.message || null,
    });
    if (result && typeof result === "object") {
      result.rateGuard = {
        throttleWaitedMs: guard.throttleWaitedMs || 0,
        recentRequests10m: (guard.recentRequests10m || 0) + 1,
      };
      if (rateLimited || captchaRequired) {
        result.yuandianFallback = resolveYuandianToken({ includeSecret: false });
      }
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
