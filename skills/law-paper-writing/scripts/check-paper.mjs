#!/usr/bin/env node
/**
 * 法学论文写作质量与去 AI 门禁检查脚本
 * 零外部依赖，Node.js >= 18，辅助核验法学学术底线、常见 AI 表达与结构信号、摘要规范及双轨引注，不替代人工语义终审。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = `法学论文写作去 AI 与合规门禁检查脚本 (check-paper.mjs)

用法:
  node check-paper.mjs <file.md | -> [选项]

选项:
  --scope <mode>         检查范围: all 默认 | body | abstract | citations
  --cite-mode <mode>     引注检查模式: dual 默认 | clic | gbt7714
  --cite-style <style>   法学脚注体例: clsci 默认 | faxuejia 允许刊名前加“载”
  --gbt-version <ver>    GB/T 7714 版本标签: 2015 默认 | 2025
  --paper-type <type>    论文类型: doctrinal 默认 | empirical 实证研究
  --rules-config <json>  自定义校规或刊规覆盖配置文件路径
  --allow-pending        存在待核验或待核引文页标记时不视为阻塞项
  --json                 以 JSON 格式输出完整报告
  --help                 显示帮助信息
`;

const BANNED_PHRASES = [
  { rule: "R1.1", label: "稀释立场套话", re: /值得注意的是|既有研究表明|不可否认的是/g },
  { rule: "R1.2", label: "模板化总结过渡词", re: /综上所述|不难发现|由此可见|总而言之/g },
  { rule: "R1.3", label: "抹平学术争议话术", re: /学界普遍认为|学界一致认为|理论界普遍认为/g },
  {
    rule: "R3.2",
    label: "空泛修饰或无依据拔高",
    re: /填补了?[^，。；]{0,8}空白|首次系统考察|具有重要意义|日益凸显|广泛关注|全面发展|深刻影响|(?:进行了|作了|开展)深入研究|赋能|抓手|护城河|底层逻辑|压舱石|数字浪潮|症结在于|补齐[^，。；]{0,10}短板|依托[^，。；]{0,12}契机|结合我国实际/g,
  },
  {
    rule: "R5.4",
    label: "编辑或模型过程残留",
    re: /按源稿|源稿的导航|材料不足以相连|本轮扫描|候选外|希望以上内容对您有所帮助|截至我的训练更新|基于可用信息/g,
  },
];

const ORDINAL_RE = /首先|其次|再次|最后/g;
const PARALLEL_RE = /既[^。！？\n]{1,25}也[^。！？\n]{1,25}更|不是[^。！？\n]{1,25}而是|只有[^。！？\n]{1,28}才能/g;
const FAKE_RANK_LEAD_RE = /^(?:最典型的是|最典型|最容易|也容易|类似的还有|同样容易|更麻烦的是|更重要的是)/;
const SLOGAN_SHORT_RE = /^(?:答案很清楚|问题也出在这里|这才是关键|值得停下来想想|这恰恰说明问题所在)[。！]?$/;
const LECTURE_TONE_RE = /结果便是|更棘手的是|两相叠加|顺着这一|反观|完全可以|恰恰|终究|毫无动静|站住脚|放到具体案件里看/g;
const BOOK_TITLE_RE = /《[^》]{1,48}》/g;
const STATUTE_ART_RE = /第\s*(?:\d+|[一二三四五六七八九十百千]+)\s*条/g;

const MODERN_WORD_RE = /若干|必须|无须|须知|即使|即便|立即|即时|即将|当即|随即|即刻|即期|仍然|仍旧|若无|倘若|如若|即便如此/g;
const STIFF_CHAR_RE = /[仍须若即]/g;
const AI_PUNCT_RE = /[“：（；]/g;
const ALL_PUNCT_RE = /[，。、；：（）“”‘’？！]/g;
const DOC_NO_PAREN_RE = /（[^）]{1,24}号）/g;
const LIST_LABEL_RE = /^\s*(?:[-*+]|\d+[.)])\s*[^，。；：\n]{1,16}：/;
const TABLE_LINE_RE = /^\s*\|/;
const PENDING_RE = /\[待核验(?:[：:][^\]]*)?\]|\[待核引文页\]/g;
const FOOTNOTE_DEF_RE = /^\s*(?:\[\^(\d+)\]:|([①②③④⑤⑥⑦⑧⑨⑩]|\d+\.)\s+)(.*)$/;
const FOOTNOTE_REF_RE = /\[\^(\d+)\]/g;
const FAKE_SUPERSCRIPT_RE = /[¹²³⁴⁵⁶⁷⁸⁹⁰]+/g;
const GBT_REF_RE = /^\s*\[(\d+)\]\s*(.+)$/;
const DOI_RE = /(?:DOI\s*[:：]|https?:\/\/(?:dx\.)?doi\.org\/)/i;
const DOC_TYPE_RE = /\[(?:J|M|D|C|N|R|S|G|Z|EB|DB|CP|P|A)(?:\/[A-Z]{2})?\]/;
const HEADING_RE = /^\s{0,3}(#{1,6})\s*(.+?)\s*$/;
const INTRO_OUTRO_RE = /引\s*言|导\s*言|导\s*论|绪\s*论|问题的提出|结\s*语|结\s*论|余\s*论/;
const STATUTE_BLOCK_RE = /^\s*>/;
const FOOTNOTE_MARK_RE = /\[\^\d+\]|[¹²³⁴⁵⁶⁷⁸⁹⁰]+|[①②③④⑤⑥⑦⑧⑨⑩]/g;
const DOC_NO_BAD_PAREN_RE = /[\u4e00-\u9fff]{2,10}[（(](?:19|20)\d{2}[）)]\d+号/;
const FOREIGN_BRACKET_RE = /(?:^|[：:，,]\s*)\[[\u4e00-\u9fff]{1,3}\][^\s]/;
const EN_CITE_PAGE_RE = /[A-Za-z]{3,}.*,\s*(?:19|20)\d{2},\s*pp?\.\s*\d+/;
const PROTECTED_QUOTE_RE = /“[^”]{10,}”|《[^》]+》/g;
const ABSTRACT_LEAD_RE = /^(?:\*\*)?摘要(?:[：:]\*\*|\*\*[：:]|[：:])\s*/;
const KEYWORD_LEAD_RE = /^(?:\*\*)?关键词(?:[：:]\*\*|\*\*[：:]|[：:])\s*/;

export function decodeBufferSmart(buf) {
  if (!Buffer.isBuffer(buf)) return String(buf ?? "");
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

function joinSoftLines(lines) {
  let out = "";
  for (const part of lines) {
    const cur = String(part || "").trim();
    if (!cur) continue;
    if (!out) {
      out = cur;
    } else if (/[A-Za-z0-9,.;:!?)]$/.test(out) || /^[A-Za-z0-9(]/.test(cur)) {
      out += ` ${cur}`;
    } else {
      out += cur;
    }
  }
  return out;
}

function makeHit(line, rule, msg, snippet) {
  return {
    line,
    rule,
    msg,
    snippet: String(snippet || "").trim().slice(0, 90),
  };
}

function parseArgs(argv) {
  const opts = {
    target: null,
    scope: "all",
    citeMode: "dual",
    citeStyle: "clsci",
    gbtVersion: "2015",
    paperType: "doctrinal",
    rulesConfigPath: null,
    allowPending: false,
    asJson: false,
    help: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--json") opts.asJson = true;
    else if (a === "--allow-pending") opts.allowPending = true;
    else if (a === "--scope") opts.scope = argv[++i];
    else if (a === "--cite-mode") opts.citeMode = argv[++i];
    else if (a === "--cite-style") opts.citeStyle = argv[++i];
    else if (a === "--gbt-version") opts.gbtVersion = argv[++i];
    else if (a === "--paper-type") opts.paperType = argv[++i];
    else if (a === "--rules-config") opts.rulesConfigPath = argv[++i];
    else if (!a.startsWith("-") || a === "-") opts.target = a;
    else throw new Error(`未知选项: ${a}`);
  }
  if (!["all", "body", "abstract", "citations"].includes(opts.scope)) {
    throw new Error(`无效的 --scope: ${opts.scope}`);
  }
  if (!["dual", "clic", "gbt7714"].includes(opts.citeMode)) {
    throw new Error(`无效的 --cite-mode: ${opts.citeMode}`);
  }
  if (!["clsci", "faxuejia"].includes(opts.citeStyle)) {
    throw new Error(`无效的 --cite-style: ${opts.citeStyle}`);
  }
  if (!["2015", "2025"].includes(opts.gbtVersion)) {
    throw new Error(`无效的 --gbt-version: ${opts.gbtVersion}`);
  }
  if (!["doctrinal", "empirical"].includes(opts.paperType)) {
    throw new Error(`无效的 --paper-type: ${opts.paperType}`);
  }
  return opts;
}

function splitSections(lines, allowBareCitations = false) {
  const sec = {
    abstract: [],
    keywords: [],
    body: [],
    footnotes: [],
    references: [],
    hasExplicitAbstract: false,
  };
  let mode = "body";
  let inFence = false;
  let seenSectionHeading = false;
  let inIntroOutro = false;
  let pendingAbsPara = null;
  let pendingBodyPara = null;

  const flushAbsPara = () => {
    if (pendingAbsPara && pendingAbsPara.lines.length > 0) {
      sec.abstract.push([pendingAbsPara.lineNo, joinSoftLines(pendingAbsPara.lines)]);
    }
    pendingAbsPara = null;
  };

  const flushBodyPara = () => {
    if (pendingBodyPara && pendingBodyPara.lines.length > 0) {
      sec.body.push([pendingBodyPara.lineNo, pendingBodyPara.tag, joinSoftLines(pendingBodyPara.lines), pendingBodyPara.subId]);
    }
    pendingBodyPara = null;
  };
  let curSubId = null;
  let subSeq = 0;

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const raw = lines[i];
    const s = raw.trim();
    if (s.startsWith("```")) {
      flushAbsPara();
      flushBodyPara();
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;

    if (!s) {
      flushAbsPara();
      flushBodyPara();
      continue;
    }

    const mh = raw.match(HEADING_RE);
    if (mh) {
      flushAbsPara();
      flushBodyPara();
      const level = mh[1].length;
      const title = mh[2];
      if (level >= 2) seenSectionHeading = true;
      if (/摘\s*要/.test(title)) {
        mode = "abstract";
        sec.hasExplicitAbstract = true;
      } else if (/参考文献|GB\/T\s*7714/i.test(title)) {
        mode = "references";
      } else if (/脚\s*注|注\s*释|法学引注/.test(title)) {
        mode = "footnotes";
      } else {
        mode = "body";
        inIntroOutro = INTRO_OUTRO_RE.test(title);
        if (level === 3) {
          subSeq += 1;
          curSubId = `H3#${subSeq}:${title}`;
        } else if (level <= 2) {
          curSubId = null;
        }
      }
      continue;
    }

    if (ABSTRACT_LEAD_RE.test(s)) {
      flushAbsPara();
      flushBodyPara();
      sec.hasExplicitAbstract = true;
      mode = "abstract";
      const body = s.replace(ABSTRACT_LEAD_RE, "").trim();
      if (body) pendingAbsPara = { lineNo, lines: [body] };
      continue;
    }

    if (KEYWORD_LEAD_RE.test(s)) {
      flushAbsPara();
      flushBodyPara();
      const kwBody = s.replace(KEYWORD_LEAD_RE, "").trim();
      sec.keywords.push([lineNo, kwBody]);
      if (mode === "abstract") mode = "body";
      continue;
    }

    // 真实 Markdown 脚注定义优先于章节模式，避免参考文献节后的脚注被误归为书目
    if (/^\s*\[\^\d+\]:/.test(raw)) {
      flushAbsPara();
      flushBodyPara();
      sec.footnotes.push([lineNo, raw]);
      continue;
    }

    if (mode === "references" || (allowBareCitations && !seenSectionHeading && GBT_REF_RE.test(raw))) {
      flushAbsPara();
      flushBodyPara();
      sec.references.push([lineNo, raw]);
      continue;
    }
    if (
      mode === "footnotes" ||
      (allowBareCitations && !seenSectionHeading && FOOTNOTE_DEF_RE.test(raw))
    ) {
      flushAbsPara();
      flushBodyPara();
      sec.footnotes.push([lineNo, raw]);
      continue;
    }
    if (mode === "abstract") {
      if (!pendingAbsPara) pendingAbsPara = { lineNo, lines: [s] };
      else pendingAbsPara.lines.push(s);
      continue;
    }

    const tag = inIntroOutro || !seenSectionHeading ? "IO" : "BODY";
    if (STATUTE_BLOCK_RE.test(raw) || TABLE_LINE_RE.test(raw) || /^\s*(?:[-*+]|\d+[.)])\s+/.test(raw)) {
      flushBodyPara();
      sec.body.push([lineNo, tag, raw, curSubId]);
      continue;
    }
    if (!pendingBodyPara || pendingBodyPara.tag !== tag || pendingBodyPara.subId !== curSubId) {
      flushBodyPara();
      pendingBodyPara = { lineNo, tag, lines: [s], subId: curSubId };
    } else {
      pendingBodyPara.lines.push(s);
    }
  }
  flushAbsPara();
  flushBodyPara();
  return sec;
}

function checkBody(items, fails, warns, rulesCfg = {}) {
  let stiffTotal = 0;
  let charTotal = 0;
  let aiPunct = 0;
  let allPunct = 0;
  const parallelLines = [];
  const benwenHits = [];
  const countryTerms = new Set();
  let consecutiveFakeRanks = 0;
  let consecutiveShortCaps = 0;
  let lectureHits = [];
  const subStats = new Map();
  const exemptSet = new Set(Array.isArray(rulesCfg.exemptPhrases) ? rulesCfg.exemptPhrases : []);
  const extraBanned = Array.isArray(rulesCfg.extraBannedPhrases) ? rulesCfg.extraBannedPhrases : [];

  for (const [lineNo, tag, raw, subId = null] of items) {
    if (STATUTE_BLOCK_RE.test(raw) || TABLE_LINE_RE.test(raw)) {
      consecutiveFakeRanks = 0;
      consecutiveShortCaps = 0;
      continue;
    }
    const plain = raw.replace(/[*_`]/g, "");
    let scanText = plain.replace(PROTECTED_QUOTE_RE, (m) => " ".repeat(m.length));
    for (const ex of exemptSet) {
      if (ex) scanText = scanText.split(String(ex)).join(" ".repeat(String(ex).length));
    }

    for (const { rule, label, re } of BANNED_PHRASES) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(scanText)) !== null) {
        fails.push(makeHit(lineNo, rule, `命中${label}：${m[0]}`, plain));
      }
    }
    for (const extra of extraBanned) {
      if (!extra) continue;
      const phrase = String(extra);
      if (scanText.includes(phrase)) {
        fails.push(makeHit(lineNo, "CUSTOM.BANNED", `命中校规或刊规禁用表述：${phrase}`, plain));
      }
    }

    const ordinals = scanText.match(ORDINAL_RE) || [];
    if (ordinals.length >= 3) {
      fails.push(makeHit(lineNo, "R1.2", "同段密集堆砌模板序数词：首先、其次、再次、最后", plain));
    }

    const parallels = scanText.match(PARALLEL_RE) || [];
    if (parallels.length >= 2) {
      fails.push(makeHit(lineNo, "R1.2", "同段反复使用演讲式工整句式", plain));
    } else if (parallels.length === 1) {
      parallelLines.push([lineNo, plain]);
    }

    if (FAKE_RANK_LEAD_RE.test(plain.trim())) {
      consecutiveFakeRanks += 1;
      if (consecutiveFakeRanks >= 2) {
        warns.push(makeHit(lineNo, "R5.1", "连续段落以“最典型/最容易/也容易”等假排名开头，疑似隐藏排比", plain));
      }
    } else {
      consecutiveFakeRanks = 0;
    }

    if (SLOGAN_SHORT_RE.test(plain.trim())) {
      warns.push(makeHit(lineNo, "R5.2", "出现脱离论证推进的短句口号，建议删除或补足实质判断", plain));
    }

    if (FAKE_SUPERSCRIPT_RE.test(plain)) {
      FAKE_SUPERSCRIPT_RE.lastIndex = 0;
      warns.push(makeHit(lineNo, "R4.4", "正文使用手打上标字符，建议统一改用 Markdown 真实脚注语法 [^n]", plain));
    }

    if (tag !== "IO") {
      const bm = scanText.match(/本文/g) || [];
      for (let k = 0; k < bm.length; k++) benwenHits.push([lineNo, plain]);
    }

    const noLaw = plain.replace(/《[^》]*中华人民共和国[^》]*》/g, "");
    const woguoCount = (noLaw.match(/我国/g) || []).length;
    if (woguoCount >= 3) {
      fails.push(makeHit(lineNo, "R2.3", "单段机械堆砌“我国”达到 3 次及以上", plain));
    }
    if (noLaw.includes("我国")) countryTerms.add("我国");
    if (noLaw.includes("中华人民共和国")) countryTerms.add("中华人民共和国");

    FOOTNOTE_MARK_RE.lastIndex = 0;
    const marks = [...plain.matchAll(FOOTNOTE_MARK_RE)];
    const sentCnt = (plain.match(/[。！？]/g) || []).length;
    if (sentCnt >= 2 && marks.length === 1 && marks[0].index + marks[0][0].length >= plain.trim().length - 2) {
      warns.push(makeHit(lineNo, "R4.2", "多句段落仅在段尾出现角标，请核查是否将引用内容与作者自述混排；若确属全段同源请保持自然断句，切勿合并为超长分号句以消除提示", plain));
    }

    const noFoot = plain.replace(FOOTNOTE_MARK_RE, "").trim();
    const sentences = noFoot.split(/[。！？]/).map((s) => s.trim()).filter(Boolean);
    for (const s of sentences) {
      const stripped = s.replace(BOOK_TITLE_RE, "").replace(DOC_NO_PAREN_RE, "").replace(/（[^）]{1,36}）/g, "").replace(/\s+/g, "");
      const semiCnt = (s.match(/；/g) || []).length;
      if (stripped.length > 90 || semiCnt >= 3) {
        warns.push(makeHit(lineNo, "R5.5", `单句过长或分号过多（剔除书名号与括号后 ${stripped.length} 字，含 ${semiCnt} 个分号），可能存在信息过载，建议按判断边界拆句`, s));
      }
      const bookCnt = (s.match(BOOK_TITLE_RE) || []).length;
      const artCnt = (s.match(STATUTE_ART_RE) || []).length;
      if (bookCnt >= 4 || (bookCnt >= 3 && artCnt >= 4)) {
        warns.push(makeHit(lineNo, "R5.6", `单句密集罗列多部法规或条款（${bookCnt} 处书名号、${artCnt} 处条文号），建议拆句或将次要出处移入脚注`, s));
      }
    }

    if (sentences.length >= 2 && sentences[0].length <= 22 && !/^[《“]/.test(sentences[0])) {
      consecutiveShortCaps += 1;
      if (consecutiveShortCaps >= 3) {
        warns.push(makeHit(lineNo, "R5.7", "连续多段以短句起笔，请核查是否存在“段首总括帽 + 分述”的结构同质化", sentences[0]));
      }
    } else {
      consecutiveShortCaps = 0;
    }

    LECTURE_TONE_RE.lastIndex = 0;
    const paraLectures = scanText.match(LECTURE_TONE_RE) || [];
    if (paraLectures.length >= 2) {
      warns.push(makeHit(lineNo, "R5.8", `单段多次出现讲解腔或冗余强调副词（${paraLectures.join("、")}），建议回调克制书面语`, plain));
    }
    for (const hit of paraLectures) lectureHits.push([lineNo, hit, plain]);

    if (subId && !/^\s*(?:[-*+]|\d+[.)])\s+/.test(raw)) {
      const st = subStats.get(subId) || { paras: 0, chars: 0, firstLine: lineNo };
      st.paras += 1;
      st.chars += noFoot.replace(/\s+/g, "").length;
      subStats.set(subId, st);
    }

    const cleanMetric = scanText.replace(PENDING_RE, "").replace(LIST_LABEL_RE, "");
    const zhChars = (cleanMetric.match(/[\u4e00-\u9fff]/g) || []).length;
    charTotal += zhChars;
    const stiffCnt = (cleanMetric.replace(MODERN_WORD_RE, "").match(STIFF_CHAR_RE) || []).length;
    stiffTotal += stiffCnt;
    if (stiffCnt >= 4) {
      fails.push(makeHit(lineNo, "R2.1", `单段高频使用生硬单字仍/须/若/即共 ${stiffCnt} 次`, plain));
    }

    const punctText = cleanMetric.replace(DOC_NO_PAREN_RE, "");
    aiPunct += (punctText.match(AI_PUNCT_RE) || []).length;
    allPunct += (punctText.match(ALL_PUNCT_RE) || []).length;
  }

  if (benwenHits.length >= 2) {
    for (const [ln, txt] of benwenHits) {
      fails.push(makeHit(ln, "R2.5", "正文非导言或结语段反复出现“本文”表态", txt));
    }
  } else if (benwenHits.length === 1) {
    const [ln, txt] = benwenHits[0];
    warns.push(makeHit(ln, "R2.5", "正文非导言或结语段出现“本文”，建议直接陈述论断", txt));
  }

  if (
    parallelLines.length > 0 &&
    ((charTotal < 1500 && parallelLines.length >= 2) ||
      (charTotal >= 1500 && parallelLines.length / (charTotal / 1000) > 1.0))
  ) {
    for (const [ln, txt] of parallelLines) {
      fails.push(makeHit(ln, "R1.2", "全文反复使用演讲式工整句式", txt));
    }
  }

  if (charTotal >= 200 && stiffTotal / (charTotal / 500) > 4.5) {
    fails.push(makeHit(0, "R2.1", `全篇生硬单字仍/须/若/即密度过高：${stiffTotal} 次 / ${charTotal} 字`, ""));
  }

  if (allPunct >= 12 && aiPunct >= 6 && aiPunct / allPunct > 0.3) {
    const pct = Math.round((aiPunct / allPunct) * 100);
    fails.push(makeHit(0, "R2.2", `高频异常标点占比过高：${aiPunct}/${allPunct} (${pct}%)`, ""));
  }

  if (countryTerms.has("我国") && countryTerms.has("中华人民共和国")) {
    warns.push(makeHit(0, "R2.3", "正文非法律全称处同时混用“我国”与“中华人民共和国”，建议统一", ""));
  }

  if (lectureHits.length >= 4) {
    const terms = [...new Set(lectureHits.map((x) => x[1]))].slice(0, 6).join("、");
    warns.push(makeHit(0, "R5.8", `全篇高频出现学术讲解腔或冗余强调副词共 ${lectureHits.length} 次（含 ${terms}），建议整体回调克制书面语`, ""));
  }

  const subs = [...subStats.values()].filter((st) => st.paras >= 2 && st.chars >= 150);
  if (subs.length >= 3) {
    const sameParaCnt = subs.every((st) => st.paras === subs[0].paras);
    const avgChars = subs.reduce((acc, st) => acc + st.chars, 0) / subs.length;
    const spread = (Math.max(...subs.map((st) => st.chars)) - Math.min(...subs.map((st) => st.chars))) / avgChars;
    if (sameParaCnt && spread < 0.15) {
      warns.push(makeHit(0, "R5.9", `多个同级小节段落数相同（各 ${subs[0].paras} 段）且篇幅高度接近，请核查是否存在跨节结构同质化`, ""));
    }
  }
}

function checkAbstract(absItems, kwItems, paperType, fails, warns, rulesCfg = {}) {
  if (absItems.length === 0) return;
  const minChars = Number.isFinite(Number(rulesCfg.abstractMinChars)) ? Number(rulesCfg.abstractMinChars) : 200;
  const maxChars = Number.isFinite(Number(rulesCfg.abstractMaxChars)) ? Number(rulesCfg.abstractMaxChars) : 300;
  const allowMultiPara = Boolean(rulesCfg.abstractAllowMultiPara);
  const allowBenwen = Boolean(rulesCfg.abstractAllowBenwen);
  const kwMin = Number.isFinite(Number(rulesCfg.keywordsMin)) ? Number(rulesCfg.keywordsMin) : 3;
  const kwMax = Number.isFinite(Number(rulesCfg.keywordsMax)) ? Number(rulesCfg.keywordsMax) : 5;

  if (!allowMultiPara && absItems.length > 1) {
    fails.push(makeHit(absItems[1][0], "ABS.2", `摘要应为单段落，当前共 ${absItems.length} 段`, absItems[1][1]));
  }
  const full = absItems.map(([, t]) => t.trim()).join("");
  const ln = absItems[0][0];
  const count = full.replace(/\s+/g, "").length;
  if (count < minChars || count > maxChars) {
    fails.push(makeHit(ln, "ABS.1", `摘要字数应在 ${minChars} 至 ${maxChars} 字之间，当前 ${count} 字`, full));
  }
  if (!allowBenwen) {
    const forb = full.match(/本文|笔者|本人|作者认为/);
    if (forb) {
      fails.push(makeHit(ln, "ABS.3", `摘要不得出现第一人称或元主语“${forb[0]}”`, full));
    }
  }
  if (/[？！?!]/.test(full)) {
    fails.push(makeHit(ln, "ABS.4", "摘要应全部使用陈述句，不得出现问号或感叹号", full));
  }
  if (paperType === "empirical" && !/(样本|裁判文书|案例|实证|统计|回归|判决)/.test(full)) {
    warns.push(makeHit(ln, "ABS.6", "实证研究摘要建议保留必要的样本规模与方法信息", full));
  }
  if (kwItems.length > 0) {
    const [kLn, kTxt] = kwItems[0];
    const kws = kTxt.split(/[;；、，,\s]+/).map((x) => x.trim()).filter(Boolean);
    if (kws.length < kwMin || kws.length > kwMax) {
      warns.push(makeHit(kLn, "ABS.5", `关键词数量建议在 ${kwMin} 至 ${kwMax} 个之间，当前 ${kws.length} 个`, kTxt));
    }
  }
}

function checkClic(footnotes, citeStyle, fails, warns) {
  for (const [ln, raw] of footnotes) {
    const m = raw.match(FOOTNOTE_DEF_RE);
    const txt = (m ? m[3] : raw).trim();
    if (!txt) continue;

    const isEnCite =
      EN_CITE_PAGE_RE.test(txt) ||
      (!/[《》]/.test(txt) && (txt.match(/[A-Za-z]+/g) || []).length >= 4);

    if (!isEnCite && /(?:^|[\s，,])(?:[Pp]\.\s*\d+|页\s*\d+|第[一二三四五六七八九十百]+页)/.test(txt)) {
      fails.push(makeHit(ln, "CLIC.1", "页码格式不规范，应使用阿拉伯数字“第X页”", txt));
    }
    if (citeStyle === "clsci" && /载于?《/.test(txt) && !/主编|集刊|论丛|公报|论文集|文集/.test(txt)) {
      fails.push(makeHit(ln, "CLIC.2", "按法学引注手册体例，期刊论文引注不应加“载/载于”；若投《法学家》请传 --cite-style faxuejia", txt));
    }
    if (/《[^》]*《/.test(txt)) {
      fails.push(makeHit(ln, "CLIC.3", "书名号嵌套错误，内层应改用单书名号〈〉", txt));
    }
    if (/最高院|北大出版社|[^\s：:《]+著《/.test(txt)) {
      fails.push(makeHit(ln, "CLIC.4", "存在非规范简称或“著《”格式，应写全称并用“作者：《书名》”", txt));
    }
    if (DOC_NO_BAD_PAREN_RE.test(txt)) {
      fails.push(makeHit(ln, "CLIC.5", "规范性文件或司法解释发文字号应使用六角括号〔YYYY〕", txt));
    }
    if (FOREIGN_BRACKET_RE.test(txt)) {
      warns.push(makeHit(ln, "CLIC.6", "外籍作者国籍方括号后建议保留空格", txt));
    }
    if (!isEnCite && /[\u4e00-\u9fff]/.test(txt) && !txt.endsWith("。")) {
      warns.push(makeHit(ln, "CLIC.7", "中文脚注建议以中文句号收尾", txt));
    }
  }
}

function checkFootnoteLinkage(lines, fails, { requireRefs = true } = {}) {
  const refOrder = [];
  const refCounts = new Map();
  const defs = new Map();
  let inFence = false;
  let currentDefId = null;

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const raw = lines[i];
    if (raw.trim().startsWith("```")) {
      inFence = !inFence;
      currentDefId = null;
      continue;
    }
    if (inFence) continue;
    const dm = raw.match(/^\s*\[\^(\d+)\]:\s*(.*)$/);
    if (dm) {
      const id = dm[1];
      const text = dm[2].trim();
      if (defs.has(id)) {
        fails.push(makeHit(lineNo, "FN.DUP", `脚注定义 [^${id}] 重复出现`, raw));
      } else {
        defs.set(id, { lineNo, text });
      }
      currentDefId = id;
      continue;
    }
    if (currentDefId && /^\s{2,}\S/.test(raw)) {
      const entry = defs.get(currentDefId);
      entry.text = `${entry.text} ${raw.trim()}`.trim();
      continue;
    }
    currentDefId = null;

    FOOTNOTE_REF_RE.lastIndex = 0;
    let rm;
    while ((rm = FOOTNOTE_REF_RE.exec(raw)) !== null) {
      const id = rm[1];
      refOrder.push({ id, lineNo });
      refCounts.set(id, (refCounts.get(id) || 0) + 1);
    }
  }

  for (const [id, info] of defs) {
    if (!info.text) {
      fails.push(makeHit(info.lineNo, "FN.EMPTY_DEF", `脚注定义 [^${id}] 内容为空`, `[^${id}]:`));
    }
  }

  const hasAnyRef = refOrder.length > 0;
  if (!requireRefs && !hasAnyRef) {
    return;
  }

  const seenRefs = new Set();
  let expectedSeq = 1;
  for (const { id, lineNo } of refOrder) {
    if (!defs.has(id)) {
      fails.push(makeHit(lineNo, "FN.MISSING_DEF", `正文脚注角标 [^${id}] 缺少对应的脚注定义`, `[^${id}]`));
    }
    if (seenRefs.has(id)) {
      fails.push(makeHit(lineNo, "FN.DUP_REF", `正文重复引用了同一脚注角标 [^${id}]，请为每次引用分配独立递增脚注序号`, `[^${id}]`));
    } else {
      seenRefs.add(id);
      if (Number(id) !== expectedSeq) {
        fails.push(makeHit(lineNo, "FN.ORDER", `正文脚注编号不连续或错序：期望 [^${expectedSeq}]，实际 [^${id}]`, `[^${id}]`));
      }
      expectedSeq += 1;
    }
  }

  for (const [id, info] of defs) {
    if (!seenRefs.has(id)) {
      fails.push(makeHit(info.lineNo, "FN.ORPHAN_DEF", `脚注定义 [^${id}] 在正文中未被引用`, `[^${id}]:`));
    }
  }
}

function checkGbt7714(refs, gbtVersion, fails, warns, rulesCfg = {}) {
  let expected = 1;
  const seenBodies = new Set();
  let foreignCount = 0;
  for (const [ln, raw] of refs) {
    const s = raw.trim();
    if (DOI_RE.test(s)) {
      fails.push(makeHit(ln, "GBT.1", `GB/T 7714-${gbtVersion} 参考文献残留 DOI 字段，必须清除`, s));
    }
    const m = s.match(GBT_REF_RE);
    if (!m) {
      warns.push(makeHit(ln, "GBT.2", "参考文献条目缺少标准顺序编码 [序号]", s));
      continue;
    }
    const num = Number(m[1]);
    const body = m[2].trim();
    if (num !== expected) {
      fails.push(makeHit(ln, "GBT.2", `参考文献序号不连续：期望 [${expected}]，实际 [${num}]`, s));
    }
    expected = num + 1;
    if (!DOC_TYPE_RE.test(body)) {
      fails.push(makeHit(ln, "GBT.3", "缺少合法 GB/T 7714 文献类型标识", s));
    }
    const norm = body.replace(/\s+/g, "");
    if (seenBodies.has(norm)) {
      fails.push(makeHit(ln, "GBT.4", "存在重复参考文献条目", s));
    }
    seenBodies.add(norm);
    if (!/[\u4e00-\u9fff]/.test(body) && (body.match(/[A-Za-z]{2,}/g) || []).length >= 3) {
      foreignCount += 1;
    }
    if (!body.endsWith(".")) {
      warns.push(makeHit(ln, "GBT.5", "GB/T 7714 条目建议以英文句点收尾", s));
    }
  }
  const minRefs = Number(rulesCfg.minReferences || 0);
  if (minRefs > 0 && seenBodies.size < minRefs) {
    fails.push(makeHit(0, "CUSTOM.MIN_REFS", `参考文献总篇数不足校规要求：至少 ${minRefs} 篇，当前 ${seenBodies.size} 篇`, ""));
  }
  const minForeign = Number(rulesCfg.minForeignReferences || 0);
  if (minForeign > 0 && foreignCount < minForeign) {
    fails.push(makeHit(0, "CUSTOM.MIN_FOREIGN_REFS", `外文参考文献不足校规要求：至少 ${minForeign} 篇，当前 ${foreignCount} 篇`, ""));
  }
}

export function auditPaperText(
  text,
  {
    scope = "all",
    citeMode = "dual",
    citeStyle = "clsci",
    gbtVersion = "2015",
    paperType = "doctrinal",
    allowPending = false,
    rulesConfig = {},
  } = {},
) {
  const effectiveCiteStyle = rulesConfig.citeStyle || citeStyle;
  const effectiveGbtVersion = String(rulesConfig.gbtVersion || gbtVersion);
  const lines = String(text || "").split(/\r?\n/);
  const fails = [];
  const warns = [];
  const pending = [];

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const line = lines[i];
    PENDING_RE.lastIndex = 0;
    let m;
    while ((m = PENDING_RE.exec(line)) !== null) {
      pending.push({ line: lineNo, marker: m[0] });
    }
  }

  const sec = splitSections(lines, scope === "citations");

  if (scope === "abstract") {
    if (sec.hasExplicitAbstract) {
      checkAbstract(sec.abstract, sec.keywords, paperType, fails, warns, rulesConfig);
    } else {
      const paras = [];
      let cur = null;
      for (let i = 0; i < lines.length; i++) {
        const s = lines[i].trim();
        if (!s || HEADING_RE.test(lines[i]) || KEYWORD_LEAD_RE.test(s)) {
          if (cur) {
            paras.push([cur.lineNo, joinSoftLines(cur.lines)]);
            cur = null;
          }
          continue;
        }
        if (!cur) cur = { lineNo: i + 1, lines: [s] };
        else cur.lines.push(s);
      }
      if (cur) paras.push([cur.lineNo, joinSoftLines(cur.lines)]);
      checkAbstract(paras, sec.keywords, paperType, fails, warns, rulesConfig);
    }
  } else {
    if (scope === "body" || scope === "all") {
      checkBody(sec.body, fails, warns, rulesConfig);
    }
    if (scope === "all") {
      checkAbstract(sec.abstract, sec.keywords, paperType, fails, warns, rulesConfig);
      checkFootnoteLinkage(lines, fails, { requireRefs: true });
    }
    if (scope === "citations" || scope === "all") {
      if (scope === "citations") {
        checkFootnoteLinkage(lines, fails, { requireRefs: false });
      }
      if (citeMode === "dual" || citeMode === "clic") {
        checkClic(sec.footnotes, effectiveCiteStyle, fails, warns);
      }
      if (citeMode === "dual" || citeMode === "gbt7714") {
        checkGbt7714(sec.references, effectiveGbtVersion, fails, warns, rulesConfig);
      }
    }
  }

  const pendingBlocked = !allowPending && pending.length > 0;
  const status = fails.length === 0 && !pendingBlocked ? "PASS" : "FAIL";

  return {
    status,
    scope,
    citeMode,
    citeStyle: effectiveCiteStyle,
    gbtVersion: effectiveGbtVersion,
    paperType,
    hardFailCount: fails.length,
    warningCount: warns.length,
    pendingCount: pending.length,
    pendingBlocked,
    hardFails: fails,
    warnings: warns,
    pendingVerifications: pending,
  };
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv);
  } catch (err) {
    console.error(`参数错误: ${err.message}`);
    process.exit(2);
  }
  if (opts.help || !opts.target) {
    console.log(USAGE);
    process.exit(opts.help ? 0 : 2);
  }
  const rawBuf =
    opts.target === "-"
      ? fs.readFileSync(0)
      : fs.readFileSync(path.resolve(opts.target));
  const text = decodeBufferSmart(rawBuf);
  const rulesConfig = opts.rulesConfigPath
    ? JSON.parse(decodeBufferSmart(fs.readFileSync(path.resolve(opts.rulesConfigPath))))
    : {};
  const res = auditPaperText(text, { ...opts, rulesConfig });
  if (opts.asJson) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(
      `[${res.status}] fails=${res.hardFailCount} warns=${res.warningCount} pending=${res.pendingCount}`,
    );
    for (const item of res.hardFails) {
      console.log(`  FAIL L${item.line} [${item.rule}] ${item.msg}`);
    }
    for (const item of res.warnings) {
      console.log(`  WARN L${item.line} [${item.rule}] ${item.msg}`);
    }
    for (const item of res.pendingVerifications) {
      console.log(`  TODO L${item.line} ${item.marker}`);
    }
  }
  process.exit(res.status === "PASS" ? 0 : 1);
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
  main();
}
