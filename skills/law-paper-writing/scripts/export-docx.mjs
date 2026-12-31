#!/usr/bin/env node
/**
 * 法学论文零依赖原生 OOXML Word 文档导出器
 * Node.js >= 18，直接将 Markdown 论文转为带真实页下注、三线表与法学排版的 .docx 文件。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const USAGE = `法学论文 Word 文档导出器 (export-docx.mjs)

用法:
  node export-docx.mjs <input.md> --out <output.docx> [选项]

选项:
  --out <path.docx>            输出 Word 文件路径，必填
  --preset <journal|thesis>    排版预设: journal 默认为中文法学期刊，thesis 为学位论文
  --footnote-restart <mode>    页下注编号方式: page 每页重编或 continuous 全文连续
  --footnote-fmt <fmt>         脚注编号样式: circle 带圈数字或 decimal 阿拉伯数字
  --style-config <file.json>   自定义字号、字体、行距与页边距的 JSON 配置文件
  --header-text <text>         可选页眉文字，journal 默认空，thesis 默认论文主标题
  --allow-draft                允许导出含待核验或待核引文页标记的草稿版本
  --overwrite                  目标 .docx 已存在时显式允许覆盖
  --json                       以 JSON 格式输出导出摘要
  --help                       显示帮助信息
`;

const PRESETS = {
  journal: {
    pageWidthTwips: 11906,
    pageHeightTwips: 16838,
    marginTop: 1440,
    marginBottom: 1440,
    marginLeft: 1800,
    marginRight: 1800,
    bodyEastAsiaFont: "宋体",
    bodyAsciiFont: "Times New Roman",
    headingEastAsiaFont: "黑体",
    quoteEastAsiaFont: "仿宋",
    bodySizeHalfPt: 21,
    titleSizeHalfPt: 32,
    h1SizeHalfPt: 28,
    h2SizeHalfPt: 24,
    h3SizeHalfPt: 21,
    footnoteSizeHalfPt: 18,
    quoteSizeHalfPt: 20,
    lineTwips: 360,
    lineRule: "auto",
    lineAutoVal: 300,
    footnoteRestart: "page",
    footnoteFmt: "circle",
    showHeader: false,
    showFooterPageNum: true,
  },
  thesis: {
    pageWidthTwips: 11906,
    pageHeightTwips: 16838,
    marginTop: 1440,
    marginBottom: 1440,
    marginLeft: 1701,
    marginRight: 1417,
    bodyEastAsiaFont: "宋体",
    bodyAsciiFont: "Times New Roman",
    headingEastAsiaFont: "黑体",
    quoteEastAsiaFont: "仿宋",
    bodySizeHalfPt: 24,
    titleSizeHalfPt: 36,
    h1SizeHalfPt: 30,
    h2SizeHalfPt: 28,
    h3SizeHalfPt: 24,
    footnoteSizeHalfPt: 18,
    quoteSizeHalfPt: 22,
    lineTwips: 400,
    lineRule: "exact",
    lineAutoVal: 360,
    footnoteRestart: "continuous",
    footnoteFmt: "circle",
    showHeader: true,
    showFooterPageNum: true,
  },
};

const FAKE_SUPERSCRIPT_RE = /[¹²³⁴⁵⁶⁷⁸⁹⁰]+/g;
const PENDING_MARKER_RE = /\[待核验(?:[：:][^\]]*)?\]|\[待核引文页\]/g;
const XML_INVALID_CTRL_RE = /[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g;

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

function xmlEscape(str) {
  return String(str ?? "")
    .replace(XML_INVALID_CTRL_RE, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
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

function makeCrc32Table() {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
}

const CRC32_TABLE = makeCrc32Table();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const rawBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, "utf8");
    const compBuf = zlib.deflateRawSync(rawBuf, { level: 6 });
    const checksum = crc32(rawBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x5421, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function isTableSeparatorLine(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

export function splitTableRow(line) {
  let trimmed = String(line || "").trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);

  const cells = [];
  let cur = "";
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "`") {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (ch === "\\" && i + 1 < trimmed.length && trimmed[i + 1] === "|") {
      cur += "|";
      i += 1;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

export function parseMarkdownPaper(markdown, { allowDraft = false } = {}) {
  const sanitized = String(markdown || "").replace(XML_INVALID_CTRL_RE, "");
  const rawLines = sanitized.split(/\r?\n/);
  const errors = [];
  const warnings = [];
  const pendingMarkers = [];

  const footnoteDefs = new Map();
  const bodyLines = [];
  let inFence = false;
  let currentDefKey = null;

  for (let i = 0; i < rawLines.length; i++) {
    const lineNo = i + 1;
    const line = rawLines[i];
    if (line.trim().startsWith("```")) {
      inFence = !inFence;
      currentDefKey = null;
      bodyLines.push({ lineNo, text: line, inFence: true });
      continue;
    }
    if (inFence) {
      bodyLines.push({ lineNo, text: line, inFence: true });
      continue;
    }

    PENDING_MARKER_RE.lastIndex = 0;
    let pm;
    while ((pm = PENDING_MARKER_RE.exec(line)) !== null) {
      pendingMarkers.push({ line: lineNo, marker: pm[0] });
    }

    const defMatch = line.match(/^\s*\[\^([^\]]+)\]:\s*(.*)$/);
    if (defMatch) {
      const key = defMatch[1].trim();
      const val = defMatch[2].trim();
      if (footnoteDefs.has(key)) {
        errors.push(`第 ${lineNo} 行脚注定义 [^${key}] 重复`);
      } else {
        footnoteDefs.set(key, { key, lineNo, text: val });
      }
      currentDefKey = key;
      continue;
    }

    if (currentDefKey && /^\s{2,}\S/.test(line)) {
      const entry = footnoteDefs.get(currentDefKey);
      entry.text = `${entry.text} ${line.trim()}`.trim();
      continue;
    }
    currentDefKey = null;

    FAKE_SUPERSCRIPT_RE.lastIndex = 0;
    if (FAKE_SUPERSCRIPT_RE.test(line)) {
      errors.push(`第 ${lineNo} 行检测到手打上标字符，请改用 Markdown 真实脚注语法 [^n]`);
    }

    bodyLines.push({ lineNo, text: line, inFence: false });
  }

  for (const [key, def] of footnoteDefs) {
    if (!def.text.trim()) {
      errors.push(`第 ${def.lineNo} 行脚注定义 [^${key}] 内容为空`);
    }
  }

  if (pendingMarkers.length > 0 && !allowDraft) {
    errors.push(
      `发现 ${pendingMarkers.length} 处未核验占位标记，如 ${pendingMarkers[0].marker}，正式导出已阻断；如需导出草稿请传入 --allow-draft`,
    );
  }

  const blocks = [];
  const referencedKeys = [];
  const keyToWordId = new Map();
  let titleText = "";
  let inReferencesSection = false;
  let footnoteRenumbered = false;

  const registerFootnoteRefs = (text, lineNo) => {
    const re = /\[\^([^\]]+)\]/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      const key = m[1].trim();
      if (!footnoteDefs.has(key)) {
        errors.push(`第 ${lineNo} 行正文脚注角标 [^${key}] 缺少对应脚注定义`);
        continue;
      }
      if (keyToWordId.has(key)) {
        errors.push(`第 ${lineNo} 行正文重复引用了同一脚注角标 [^${key}]，请为每次引用分配独立编号`);
        continue;
      }
      referencedKeys.push(key);
      const assignedId = referencedKeys.length;
      if (String(assignedId) !== key) {
        footnoteRenumbered = true;
      }
      keyToWordId.set(key, assignedId);
    }
  };

  let idx = 0;
  while (idx < bodyLines.length) {
    const cur = bodyLines[idx];
    const trimmed = cur.text.trim();
    if (!trimmed || cur.inFence) {
      idx += 1;
      continue;
    }

    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      idx += 1;
      continue;
    }

    const hm = cur.text.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*$/);
    if (hm) {
      const level = hm[1].length;
      const text = hm[2].trim();
      registerFootnoteRefs(text, cur.lineNo);
      if (level === 1 && !titleText) {
        titleText = text;
        blocks.push({ type: "title", text, lineNo: cur.lineNo });
      } else {
        inReferencesSection = /参考文献|GB\/T\s*7714/i.test(text);
        if (/^(?:脚\s*注|注\s*释)$/.test(text)) {
          idx += 1;
          continue;
        }
        blocks.push({ type: "heading", level: Math.min(4, Math.max(1, level - 1)), text, lineNo: cur.lineNo });
      }
      idx += 1;
      continue;
    }

    const absMatch = trimmed.match(/^(?:\*\*)?摘要(?:[：:]\*\*|\*\*[：:]|[：:])\s*(.+)$/);
    if (absMatch) {
      registerFootnoteRefs(absMatch[1], cur.lineNo);
      blocks.push({ type: "abstract", label: "摘要：", text: absMatch[1].trim(), lineNo: cur.lineNo });
      idx += 1;
      continue;
    }
    const kwMatch = trimmed.match(/^(?:\*\*)?关键词(?:[：:]\*\*|\*\*[：:]|[：:])\s*(.+)$/);
    if (kwMatch) {
      blocks.push({ type: "keywords", label: "关键词：", text: kwMatch[1].trim(), lineNo: cur.lineNo });
      idx += 1;
      continue;
    }

    if (
      trimmed.includes("|") &&
      idx + 1 < bodyLines.length &&
      isTableSeparatorLine(bodyLines[idx + 1].text)
    ) {
      const header = splitTableRow(cur.text);
      for (const c of header) registerFootnoteRefs(c, cur.lineNo);
      idx += 2;
      const rows = [];
      while (idx < bodyLines.length) {
        const rText = bodyLines[idx].text.trim();
        if (!rText || !rText.includes("|")) break;
        const cells = splitTableRow(rText);
        if (cells.length !== header.length) {
          errors.push(`第 ${bodyLines[idx].lineNo} 行表格列数与表头不一致：表头 ${header.length} 列，该行 ${cells.length} 列`);
        }
        for (const c of cells) registerFootnoteRefs(c, bodyLines[idx].lineNo);
        rows.push(cells);
        idx += 1;
      }
      blocks.push({ type: "table", header, rows, lineNo: cur.lineNo });
      continue;
    }

    if (/^\s*>\s?/.test(cur.text)) {
      const qLines = [];
      const startLine = cur.lineNo;
      while (idx < bodyLines.length && /^\s*>\s?/.test(bodyLines[idx].text)) {
        const stripped = bodyLines[idx].text.replace(/^\s*>\s?/, "").trim();
        if (stripped) {
          registerFootnoteRefs(stripped, bodyLines[idx].lineNo);
          qLines.push(stripped);
        }
        idx += 1;
      }
      if (qLines.length > 0) {
        blocks.push({ type: "quote", lines: qLines, lineNo: startLine });
      }
      continue;
    }

    if (inReferencesSection && /^\s*\[\d+\]\s*/.test(trimmed)) {
      blocks.push({ type: "bibliography", text: trimmed, lineNo: cur.lineNo });
      idx += 1;
      continue;
    }

    const ulMatch = cur.text.match(/^\s*[-*+]\s+(.+)$/);
    if (ulMatch) {
      registerFootnoteRefs(ulMatch[1], cur.lineNo);
      blocks.push({ type: "list_item", prefix: "- ", text: ulMatch[1].trim(), lineNo: cur.lineNo });
      idx += 1;
      continue;
    }
    const olMatch = cur.text.match(/^\s*(\d+\.)\s+(.+)$/);
    if (olMatch) {
      registerFootnoteRefs(olMatch[2], cur.lineNo);
      blocks.push({ type: "list_item", prefix: `${olMatch[1]} `, text: olMatch[2].trim(), lineNo: cur.lineNo });
      idx += 1;
      continue;
    }

    const pLines = [];
    const startLine = cur.lineNo;
    while (idx < bodyLines.length) {
      const t = bodyLines[idx].text;
      const tr = t.trim();
      if (
        !tr ||
        bodyLines[idx].inFence ||
        /^\s{0,3}#{1,6}\s+/.test(t) ||
        /^\s*>\s?/.test(t) ||
        /^(?:-{3,}|\*{3,}|_{3,})$/.test(tr) ||
        /^\s*[-*+]\s+/.test(t) ||
        /^\s*\d+\.\s+/.test(t) ||
        (tr.includes("|") && idx + 1 < bodyLines.length && isTableSeparatorLine(bodyLines[idx + 1].text))
      ) {
        break;
      }
      registerFootnoteRefs(tr, bodyLines[idx].lineNo);
      pLines.push(tr);
      idx += 1;
    }
    if (pLines.length > 0) {
      blocks.push({ type: "paragraph", text: joinSoftLines(pLines), lineNo: startLine });
    }
  }

  for (const [key, def] of footnoteDefs) {
    if (!keyToWordId.has(key)) {
      errors.push(`第 ${def.lineNo} 行脚注定义 [^${key}] 在正文中未被引用`);
    }
  }

  const orderedFootnotes = referencedKeys.map((key) => ({
    id: keyToWordId.get(key),
    key,
    text: footnoteDefs.get(key).text,
  }));

  if (footnoteRenumbered) {
    const hasCrossRef = orderedFootnotes.some((f) => /同前注/.test(f.text));
    if (hasCrossRef) {
      errors.push("正文脚注序号存在跳号或错序，且脚注含“同前注”交叉引用，请先按 1..N 顺排编号后再导出以防错指");
    } else {
      warnings.push("正文脚注标识已按首次出现顺序重排为 1..N");
    }
  }

  return {
    title: titleText,
    blocks,
    footnotes: orderedFootnotes,
    keyToWordId,
    errors,
    warnings,
    pendingMarkers,
  };
}

function renderInlineRuns(
  text,
  keyToWordId,
  { boldDefault = false, italicDefault = false, sizeHalfPt = null, eastAsiaFont = null, renderedFnIds = null } = {},
) {
  const s = String(text || "");
  const runs = [];
  let i = 0;
  let buf = "";

  const flushBuf = () => {
    if (!buf) return;
    const rPrItems = [];
    if (eastAsiaFont) {
      rPrItems.push(`<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="${xmlEscape(eastAsiaFont)}"/>`);
    }
    if (boldDefault) rPrItems.push("<w:b/><w:bCs/>");
    if (italicDefault) rPrItems.push("<w:i/><w:iCs/>");
    if (sizeHalfPt) rPrItems.push(`<w:sz w:val="${sizeHalfPt}"/><w:szCs w:val="${sizeHalfPt}"/>`);
    const rPr = rPrItems.length > 0 ? `<w:rPr>${rPrItems.join("")}</w:rPr>` : "";
    runs.push(`<w:r>${rPr}<w:t xml:space="preserve">${xmlEscape(buf)}</w:t></w:r>`);
    buf = "";
  };

  while (i < s.length) {
    // 脚注引用 [^key]
    if (s[i] === "[" && s[i + 1] === "^") {
      const end = s.indexOf("]", i + 2);
      if (end > i + 2) {
        const key = s.slice(i + 2, end).trim();
        const id = keyToWordId.get(key);
        if (id !== undefined) {
          flushBuf();
          if (renderedFnIds) renderedFnIds.add(id);
          runs.push(
            `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="${id}"/></w:r>`,
          );
          i = end + 1;
          continue;
        }
      }
    }

    // 加粗 **...** 支持内部嵌套脚注或斜体
    if (s[i] === "*" && s[i + 1] === "*") {
      const end = s.indexOf("**", i + 2);
      if (end > i + 2) {
        flushBuf();
        const inner = s.slice(i + 2, end);
        runs.push(
          renderInlineRuns(inner, keyToWordId, {
            boldDefault: true,
            italicDefault,
            sizeHalfPt,
            eastAsiaFont,
            renderedFnIds,
          }),
        );
        i = end + 2;
        continue;
      }
    }

    // 斜体 *...* 支持内部嵌套脚注
    if (s[i] === "*" && s[i + 1] !== "*") {
      const end = s.indexOf("*", i + 1);
      if (end > i + 1) {
        flushBuf();
        const inner = s.slice(i + 1, end);
        runs.push(
          renderInlineRuns(inner, keyToWordId, {
            boldDefault,
            italicDefault: true,
            sizeHalfPt,
            eastAsiaFont,
            renderedFnIds,
          }),
        );
        i = end + 1;
        continue;
      }
    }

    // 行内代码 `...`
    if (s[i] === "`") {
      const end = s.indexOf("`", i + 1);
      if (end > i + 1) {
        flushBuf();
        const inner = s.slice(i + 1, end);
        buf += inner;
        flushBuf();
        i = end + 1;
        continue;
      }
    }

    buf += s[i];
    i += 1;
  }
  flushBuf();
  return runs.join("");
}

function buildThreeLineTableXml(block, keyToWordId, cfg, renderedFnIds) {
  const colCount = Math.max(block.header.length, ...block.rows.map((r) => r.length), 1);
  const contentWidth = cfg.pageWidthTwips - cfg.marginLeft - cfg.marginRight;
  const colWidth = Math.floor(contentWidth / colCount);
  const gridCols = Array.from({ length: colCount }, () => `<w:gridCol w:w="${colWidth}"/>`).join("");

  const renderRow = (cells, { isHeader = false, isLast = false } = {}) => {
    const topBorder = isHeader
      ? `<w:top w:val="single" w:sz="12" w:space="0" w:color="000000"/>`
      : `<w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/>`;
    const bottomBorder = isHeader
      ? `<w:bottom w:val="single" w:sz="6" w:space="0" w:color="000000"/>`
      : isLast
        ? `<w:bottom w:val="single" w:sz="12" w:space="0" w:color="000000"/>`
        : `<w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>`;

    const tcs = [];
    for (let c = 0; c < colCount; c++) {
      const val = cells[c] ?? "";
      tcs.push(
        `<w:tc><w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/><w:tcBorders>${topBorder}<w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>${bottomBorder}<w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/></w:tcBorders><w:vAlign w:val="center"/></w:tcPr><w:p><w:pPr><w:jc w:val="${isHeader ? "center" : "left"}"/><w:spacing w:before="60" w:after="60" w:line="260" w:lineRule="auto"/></w:pPr>${renderInlineRuns(val, keyToWordId, { boldDefault: isHeader, sizeHalfPt: cfg.footnoteSizeHalfPt + 2, renderedFnIds })}</w:p></w:tc>`,
      );
    }
    const trPr = isHeader ? "<w:trPr><w:tblHeader/><w:cantSplit/></w:trPr>" : "<w:trPr><w:cantSplit/></w:trPr>";
    return `<w:tr>${trPr}${tcs.join("")}</w:tr>`;
  };

  const rowsXml = [
    renderRow(block.header, { isHeader: true, isLast: block.rows.length === 0 }),
    ...block.rows.map((r, i) => renderRow(r, { isHeader: false, isLast: i === block.rows.length - 1 })),
  ].join("");

  return `<w:tbl><w:tblPr><w:tblW w:w="${contentWidth}" w:type="dxa"/><w:jc w:val="center"/><w:tblBorders><w:top w:val="single" w:sz="12" w:space="0" w:color="000000"/><w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:bottom w:val="single" w:sz="12" w:space="0" w:color="000000"/><w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/></w:tblBorders><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${gridCols}</w:tblGrid>${rowsXml}</w:tbl><w:p><w:pPr><w:spacing w:before="0" w:after="120"/></w:pPr></w:p>`;
}

function buildStylesXml(cfg) {
  const spacingAttr =
    cfg.lineRule === "exact"
      ? `w:line="${cfg.lineTwips}" w:lineRule="exact"`
      : `w:line="${cfg.lineAutoVal}" w:lineRule="auto"`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="${xmlEscape(cfg.bodyAsciiFont)}" w:hAnsi="${xmlEscape(cfg.bodyAsciiFont)}" w:eastAsia="${xmlEscape(cfg.bodyEastAsiaFont)}" w:cs="${xmlEscape(cfg.bodyAsciiFont)}"/>
        <w:sz w:val="${cfg.bodySizeHalfPt}"/>
        <w:szCs w:val="${cfg.bodySizeHalfPt}"/>
        <w:lang w:val="en-US" w:eastAsia="zh-CN"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr>
        <w:spacing w:before="0" w:after="0" ${spacingAttr}/>
      </w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:pPr><w:jc w:val="both"/><w:ind w:firstLineChars="200" w:firstLine="420"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="PaperTitle">
    <w:name w:val="Title"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:jc w:val="center"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:spacing w:before="120" w:after="240" w:line="320" w:lineRule="auto"/></w:pPr>
    <w:rPr><w:rFonts w:ascii="${xmlEscape(cfg.bodyAsciiFont)}" w:hAnsi="${xmlEscape(cfg.bodyAsciiFont)}" w:eastAsia="${xmlEscape(cfg.headingEastAsiaFont)}"/><w:b/><w:sz w:val="${cfg.titleSizeHalfPt}"/><w:szCs w:val="${cfg.titleSizeHalfPt}"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:jc w:val="left"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:spacing w:before="240" w:after="120" w:line="300" w:lineRule="auto"/><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:rFonts w:ascii="${xmlEscape(cfg.bodyAsciiFont)}" w:hAnsi="${xmlEscape(cfg.bodyAsciiFont)}" w:eastAsia="${xmlEscape(cfg.headingEastAsiaFont)}"/><w:b/><w:sz w:val="${cfg.h1SizeHalfPt}"/><w:szCs w:val="${cfg.h1SizeHalfPt}"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:jc w:val="left"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:spacing w:before="180" w:after="80" w:line="280" w:lineRule="auto"/><w:outlineLvl w:val="1"/></w:pPr>
    <w:rPr><w:rFonts w:ascii="${xmlEscape(cfg.bodyAsciiFont)}" w:hAnsi="${xmlEscape(cfg.bodyAsciiFont)}" w:eastAsia="${xmlEscape(cfg.headingEastAsiaFont)}"/><w:b/><w:sz w:val="${cfg.h2SizeHalfPt}"/><w:szCs w:val="${cfg.h2SizeHalfPt}"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:jc w:val="left"/><w:ind w:firstLineChars="200" w:firstLine="420"/><w:spacing w:before="120" w:after="60" w:line="280" w:lineRule="auto"/><w:outlineLvl w:val="2"/></w:pPr>
    <w:rPr><w:rFonts w:ascii="${xmlEscape(cfg.bodyAsciiFont)}" w:hAnsi="${xmlEscape(cfg.bodyAsciiFont)}" w:eastAsia="${xmlEscape(cfg.headingEastAsiaFont)}"/><w:b/><w:sz w:val="${cfg.h3SizeHalfPt}"/><w:szCs w:val="${cfg.h3SizeHalfPt}"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading4">
    <w:name w:val="heading 4"/>
    <w:basedOn w:val="Heading3"/>
    <w:pPr><w:outlineLvl w:val="3"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="StatuteQuote">
    <w:name w:val="Statute Quote"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:ind w:leftChars="200" w:left="420" w:rightChars="100" w:right="210" w:firstLineChars="200" w:firstLine="420"/><w:spacing w:before="100" w:after="100" w:line="280" w:lineRule="auto"/></w:pPr>
    <w:rPr><w:rFonts w:ascii="${xmlEscape(cfg.bodyAsciiFont)}" w:hAnsi="${xmlEscape(cfg.bodyAsciiFont)}" w:eastAsia="${xmlEscape(cfg.quoteEastAsiaFont)}"/><w:sz w:val="${cfg.quoteSizeHalfPt}"/><w:szCs w:val="${cfg.quoteSizeHalfPt}"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Bibliography">
    <w:name w:val="Bibliography"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:ind w:left="420" w:hanging="420" w:firstLine="0"/><w:spacing w:before="40" w:after="40" w:line="280" w:lineRule="auto"/></w:pPr>
    <w:rPr><w:sz w:val="${cfg.footnoteSizeHalfPt + 2}"/><w:szCs w:val="${cfg.footnoteSizeHalfPt + 2}"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="FootnoteText">
    <w:name w:val="footnote text"/>
    <w:pPr><w:jc w:val="both"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:spacing w:before="0" w:after="40" w:line="240" w:lineRule="auto"/></w:pPr>
    <w:rPr><w:rFonts w:ascii="${xmlEscape(cfg.bodyAsciiFont)}" w:hAnsi="${xmlEscape(cfg.bodyAsciiFont)}" w:eastAsia="${xmlEscape(cfg.bodyEastAsiaFont)}"/><w:sz w:val="${cfg.footnoteSizeHalfPt}"/><w:szCs w:val="${cfg.footnoteSizeHalfPt}"/></w:rPr>
  </w:style>
  <w:style w:type="character" w:styleId="FootnoteReference">
    <w:name w:val="footnote reference"/>
    <w:rPr><w:vertAlign w:val="superscript"/></w:rPr>
  </w:style>
</w:styles>`;
}

function buildFootnotesXml(footnotes, cfg) {
  const fnNodes = footnotes
    .map((fn) => {
      const textRuns = renderInlineRuns(fn.text, new Map(), { sizeHalfPt: cfg.footnoteSizeHalfPt });
      return `  <w:footnote w:id="${fn.id}">
    <w:p>
      <w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr>
      <w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>
      <w:r><w:rPr><w:sz w:val="${cfg.footnoteSizeHalfPt}"/><w:szCs w:val="${cfg.footnoteSizeHalfPt}"/></w:rPr><w:t xml:space="preserve"> </w:t></w:r>
      ${textRuns}
    </w:p>
  </w:footnote>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:footnote w:type="separator" w:id="-1">
    <w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:separator/></w:r></w:p>
  </w:footnote>
  <w:footnote w:type="continuationSeparator" w:id="0">
    <w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:continuationSeparator/></w:r></w:p>
  </w:footnote>
${fnNodes}
</w:footnotes>`;
}

function buildSettingsXml(cfg) {
  const numFmt = cfg.footnoteFmt === "decimal" ? "decimal" : "decimalEnclosedCircle";
  const numRestart = cfg.footnoteRestart === "continuous" ? "continuous" : "eachPage";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:footnotePr>
    <w:numFmt w:val="${numFmt}"/>
    <w:numRestart w:val="${numRestart}"/>
    <w:footnote w:id="-1"/>
    <w:footnote w:id="0"/>
  </w:footnotePr>
  <w:compat>
    <w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/>
  </w:compat>
</w:settings>`;
}

function buildHeaderXml(headerText, cfg) {
  const text = headerText ? xmlEscape(headerText) : "";
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr>
      <w:jc w:val="center"/>
      <w:ind w:firstLineChars="0" w:firstLine="0"/>
      ${text ? `<w:pBdr><w:bottom w:val="single" w:sz="4" w:space="4" w:color="808080"/></w:pBdr>` : ""}
    </w:pPr>
    ${text ? `<w:r><w:rPr><w:rFonts w:ascii="${xmlEscape(cfg.bodyAsciiFont)}" w:hAnsi="${xmlEscape(cfg.bodyAsciiFont)}" w:eastAsia="${xmlEscape(cfg.bodyEastAsiaFont)}"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr><w:t>${text}</w:t></w:r>` : ""}
  </w:p>
</w:hdr>`;
}

function buildFooterXml(showPageNum, cfg) {
  if (!showPageNum) {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p/></w:ftr>`;
  }
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p>
    <w:pPr><w:jc w:val="center"/><w:ind w:firstLineChars="0" w:firstLine="0"/></w:pPr>
    <w:r><w:rPr><w:rFonts w:ascii="${xmlEscape(cfg.bodyAsciiFont)}" w:hAnsi="${xmlEscape(cfg.bodyAsciiFont)}"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>
    <w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>
    <w:r><w:fldChar w:fldCharType="separate"/></w:r>
    <w:r><w:rPr><w:rFonts w:ascii="${xmlEscape(cfg.bodyAsciiFont)}" w:hAnsi="${xmlEscape(cfg.bodyAsciiFont)}"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr><w:t>1</w:t></w:r>
    <w:r><w:fldChar w:fldCharType="end"/></w:r>
  </w:p>
</w:ftr>`;
}

function buildDocumentXml(parsed, cfg, renderedFnIds) {
  const numFmt = cfg.footnoteFmt === "decimal" ? "decimal" : "decimalEnclosedCircle";
  const numRestart = cfg.footnoteRestart === "continuous" ? "continuous" : "eachPage";
  const bodyParts = [];

  for (const block of parsed.blocks) {
    if (block.type === "title") {
      bodyParts.push(
        `<w:p><w:pPr><w:pStyle w:val="PaperTitle"/></w:pPr>${renderInlineRuns(block.text, parsed.keyToWordId, { renderedFnIds })}</w:p>`,
      );
    } else if (block.type === "heading") {
      const styleId = `Heading${block.level}`;
      bodyParts.push(
        `<w:p><w:pPr><w:pStyle w:val="${styleId}"/></w:pPr>${renderInlineRuns(block.text, parsed.keyToWordId, { renderedFnIds })}</w:p>`,
      );
    } else if (block.type === "abstract" || block.type === "keywords") {
      const labelRun = `<w:r><w:rPr><w:rFonts w:ascii="${xmlEscape(cfg.bodyAsciiFont)}" w:hAnsi="${xmlEscape(cfg.bodyAsciiFont)}" w:eastAsia="${xmlEscape(cfg.headingEastAsiaFont)}"/><w:b/><w:sz w:val="${cfg.quoteSizeHalfPt}"/><w:szCs w:val="${cfg.quoteSizeHalfPt}"/></w:rPr><w:t xml:space="preserve">${xmlEscape(block.label)}</w:t></w:r>`;
      const contentRuns = renderInlineRuns(block.text, parsed.keyToWordId, {
        sizeHalfPt: cfg.quoteSizeHalfPt,
        eastAsiaFont: cfg.quoteEastAsiaFont,
        renderedFnIds,
      });
      bodyParts.push(
        `<w:p><w:pPr><w:ind w:left="210" w:right="210" w:firstLineChars="200" w:firstLine="400"/><w:spacing w:before="80" w:after="${block.type === "keywords" ? "200" : "80"}" w:line="280" w:lineRule="auto"/></w:pPr>${labelRun}${contentRuns}</w:p>`,
      );
    } else if (block.type === "quote") {
      for (const qLine of block.lines) {
        bodyParts.push(
          `<w:p><w:pPr><w:pStyle w:val="StatuteQuote"/></w:pPr>${renderInlineRuns(qLine, parsed.keyToWordId, { renderedFnIds })}</w:p>`,
        );
      }
    } else if (block.type === "table") {
      bodyParts.push(buildThreeLineTableXml(block, parsed.keyToWordId, cfg, renderedFnIds));
    } else if (block.type === "bibliography") {
      bodyParts.push(
        `<w:p><w:pPr><w:pStyle w:val="Bibliography"/></w:pPr>${renderInlineRuns(block.text, parsed.keyToWordId, { renderedFnIds })}</w:p>`,
      );
    } else if (block.type === "list_item") {
      bodyParts.push(
        `<w:p><w:pPr><w:ind w:left="420" w:hanging="210" w:firstLine="0"/></w:pPr>${renderInlineRuns(`${block.prefix}${block.text}`, parsed.keyToWordId, { renderedFnIds })}</w:p>`,
      );
    } else if (block.type === "paragraph") {
      bodyParts.push(
        `<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr>${renderInlineRuns(block.text, parsed.keyToWordId, { renderedFnIds })}</w:p>`,
      );
    }
  }

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${bodyParts.join("\n    ")}
    <w:sectPr>
      <w:headerReference w:type="default" r:id="rId4"/>
      <w:footerReference w:type="default" r:id="rId5"/>
      <w:footnotePr>
        <w:numFmt w:val="${numFmt}"/>
        <w:numRestart w:val="${numRestart}"/>
      </w:footnotePr>
      <w:pgSz w:w="${cfg.pageWidthTwips}" w:h="${cfg.pageHeightTwips}"/>
      <w:pgMar w:top="${cfg.marginTop}" w:right="${cfg.marginRight}" w:bottom="${cfg.marginBottom}" w:left="${cfg.marginLeft}" w:header="851" w:footer="992" w:gutter="0"/>
      <w:docGrid w:type="lines" w:linePitch="312"/>
    </w:sectPr>
  </w:body>
</w:document>`;
}

export function buildDocxBuffer(markdown, options = {}) {
  const presetName = options.preset || "journal";
  if (!PRESETS[presetName]) {
    throw new Error(`不支持的排版预设: ${presetName}，支持 journal 或 thesis`);
  }
  const cfg = {
    ...PRESETS[presetName],
    ...(options.styleConfig || {}),
  };
  if (options.footnoteRestart) {
    if (!["page", "continuous"].includes(options.footnoteRestart)) {
      throw new Error(`不支持的 --footnote-restart: ${options.footnoteRestart}`);
    }
    cfg.footnoteRestart = options.footnoteRestart;
  }
  if (options.footnoteFmt) {
    if (!["circle", "decimal"].includes(options.footnoteFmt)) {
      throw new Error(`不支持的 --footnote-fmt: ${options.footnoteFmt}`);
    }
    cfg.footnoteFmt = options.footnoteFmt;
  }

  const parsed = parseMarkdownPaper(markdown, { allowDraft: Boolean(options.allowDraft) });
  if (parsed.errors.length > 0) {
    const err = new Error(parsed.errors.join("；"));
    err.validationErrors = parsed.errors;
    throw err;
  }

  const renderedFnIds = new Set();
  const documentXml = buildDocumentXml(parsed, cfg, renderedFnIds);
  const missingRendered = parsed.footnotes.filter((f) => !renderedFnIds.has(f.id));
  if (missingRendered.length > 0) {
    throw new Error(`内部一致性校验失败：脚注 ${missingRendered.map((f) => `[^${f.key}]`).join(", ")} 未渲染到正文 XML`);
  }

  const headerText =
    options.headerText !== undefined
      ? options.headerText
      : cfg.showHeader
        ? parsed.title || ""
        : "";

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>
  <Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
  <Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>
  <Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
</Relationships>`;

  const zipBuffer = buildZipBuffer([
    { name: "[Content_Types].xml", data: contentTypesXml },
    { name: "_rels/.rels", data: rootRelsXml },
    { name: "word/_rels/document.xml.rels", data: docRelsXml },
    { name: "word/document.xml", data: documentXml },
    { name: "word/styles.xml", data: buildStylesXml(cfg) },
    { name: "word/footnotes.xml", data: buildFootnotesXml(parsed.footnotes, cfg) },
    { name: "word/settings.xml", data: buildSettingsXml(cfg) },
    { name: "word/header1.xml", data: buildHeaderXml(headerText, cfg) },
    { name: "word/footer1.xml", data: buildFooterXml(cfg.showFooterPageNum, cfg) },
  ]);

  return {
    buffer: zipBuffer,
    meta: {
      preset: presetName,
      title: parsed.title,
      blockCount: parsed.blocks.length,
      footnoteCount: parsed.footnotes.length,
      footnoteRestart: cfg.footnoteRestart,
      footnoteFmt: cfg.footnoteFmt,
      pendingCount: parsed.pendingMarkers.length,
      draftMode: Boolean(options.allowDraft && parsed.pendingMarkers.length > 0),
      warnings: parsed.warnings.length > 0 ? parsed.warnings : undefined,
    },
  };
}

export function exportMarkdownToDocx(inputPath, outputPath, options = {}) {
  const absIn = path.resolve(inputPath);
  const absOut = path.resolve(outputPath);
  if (!fs.existsSync(absIn)) {
    throw new Error(`输入文件不存在: ${absIn}`);
  }
  if (fs.existsSync(absOut) && !options.overwrite) {
    throw new Error(`输出文件已存在，默认拒绝覆盖，如需替换请传入 --overwrite: ${absOut}`);
  }
  const markdown = decodeBufferSmart(fs.readFileSync(absIn));
  const { buffer, meta } = buildDocxBuffer(markdown, options);

  const outDir = path.dirname(absOut);
  fs.mkdirSync(outDir, { recursive: true });
  const tempPath = path.join(outDir, `.lrt_docx_${process.pid}_${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tempPath, buffer);
    if (options.overwrite) {
      fs.renameSync(tempPath, absOut);
    } else {
      try {
        fs.linkSync(tempPath, absOut);
        fs.unlinkSync(tempPath);
      } catch (linkErr) {
        if (linkErr?.code === "EEXIST") {
          throw new Error(`输出文件已存在，拒绝覆盖: ${absOut}`);
        }
        fs.writeFileSync(absOut, buffer, { flag: "wx" });
        fs.unlinkSync(tempPath);
      }
    }
  } catch (err) {
    try {
      fs.unlinkSync(tempPath);
    } catch {}
    throw err;
  }

  return {
    ok: true,
    inputPath: absIn,
    outputPath: absOut,
    sizeBytes: buffer.length,
    ...meta,
  };
}

function parseCli(argv) {
  const opts = {
    input: null,
    out: null,
    preset: "journal",
    footnoteRestart: undefined,
    footnoteFmt: undefined,
    styleConfigPath: null,
    headerText: undefined,
    allowDraft: false,
    overwrite: false,
    asJson: false,
    help: false,
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "--allow-draft") opts.allowDraft = true;
    else if (a === "--overwrite") opts.overwrite = true;
    else if (a === "--json") opts.asJson = true;
    else if (a === "--out") opts.out = argv[++i];
    else if (a === "--preset") opts.preset = argv[++i];
    else if (a === "--footnote-restart") opts.footnoteRestart = argv[++i];
    else if (a === "--footnote-fmt") opts.footnoteFmt = argv[++i];
    else if (a === "--style-config") opts.styleConfigPath = argv[++i];
    else if (a === "--header-text") opts.headerText = argv[++i];
    else if (!a.startsWith("-")) opts.input = a;
    else throw new Error(`未知选项: ${a}`);
  }
  return opts;
}

function main() {
  let opts;
  try {
    opts = parseCli(process.argv);
  } catch (err) {
    console.error(`参数错误: ${err.message}`);
    process.exit(2);
  }
  if (opts.help || !opts.input || !opts.out) {
    console.log(USAGE);
    process.exit(opts.help ? 0 : 2);
  }
  try {
    const styleConfig = opts.styleConfigPath
      ? JSON.parse(decodeBufferSmart(fs.readFileSync(path.resolve(opts.styleConfigPath))))
      : undefined;
    const res = exportMarkdownToDocx(opts.input, opts.out, {
      preset: opts.preset,
      footnoteRestart: opts.footnoteRestart,
      footnoteFmt: opts.footnoteFmt,
      styleConfig,
      headerText: opts.headerText,
      allowDraft: opts.allowDraft,
      overwrite: opts.overwrite,
    });
    if (opts.asJson) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(
        `[OK] 已导出 Word 文档: ${res.outputPath} (${res.sizeBytes} bytes, 预设=${res.preset}, 真实脚注=${res.footnoteCount} 条, 编号=${res.footnoteRestart}/${res.footnoteFmt})`,
      );
    }
  } catch (err) {
    if (opts.asJson) {
      console.log(JSON.stringify({ ok: false, error: err.message, validationErrors: err.validationErrors }, null, 2));
    } else {
      console.error(`[FAIL] Word 导出失败: ${err.message}`);
    }
    process.exit(1);
  }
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
