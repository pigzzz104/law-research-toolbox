#!/usr/bin/env node
/**
 * 法学论文零依赖原生 OOXML Word 文档导出器
 * Node.js >= 18，支持独立生成与基于任意高校 .docx 模板的探测、样式映射与正文/真实页下注注入。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const USAGE = `法学论文 Word 文档导出器 (export-docx.mjs)

用法:
  1. 独立导出:
     node export-docx.mjs <input.md> --out <output.docx> [选项]
  2. 探测高校模板结构:
     node export-docx.mjs --inspect-template <school.docx> [--json]
  3. 套用高校 Word 模板注入导出:
     node export-docx.mjs <input.md> --template <school.docx> --out <output.docx> [--template-map <map.json>] [选项]

选项:
  --out <path.docx>            输出 Word 文件路径
  --inspect-template <docx>    只读解析模板的样式映射、页边距与段落索引结构
  --template <school.docx>     基于已有 Word 模板保留封面、校徽、分节页码与目录并注入正文与真实页下注
  --template-map <map.json>    模板注入映射配置，支持段落更新、正文起止区间与说明段清理
  --preset <journal|thesis>    排版预设: journal 默认为中文法学期刊，thesis 为学位论文
  --footnote-restart <mode>    页下注编号方式: page 每页重编或 continuous 全文连续
  --footnote-fmt <fmt>         脚注编号样式: circle 带圈数字或 decimal 阿拉伯数字
  --style-config <file.json>   自定义字号、字体、标题对齐、行距与页边距的 JSON 配置文件
  --header-text <text>         独立导出时的可选页眉文字
  --allow-draft                允许导出含待核验或待核引文页标记的草稿版本
  --overwrite                  目标 .docx 已存在时显式允许覆盖
  --json                       以 JSON 格式输出结构化结果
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
    h1Align: "left",
    h2Align: "left",
    h3Align: "left",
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
    h1Align: "center",
    h2Align: "left",
    h3Align: "left",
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

function xmlUnescape(str) {
  return String(str ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function extractPlainTextFromXml(xml) {
  const parts = [];
  const re = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    parts.push(xmlUnescape(m[1]));
  }
  return parts.join("");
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

export function readZipEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error("无效的 .docx 文件：文件过小或非 ZIP 容器");
  }
  const minEocd = Math.max(0, buf.length - 65557);
  let eocdPos = -1;
  for (let p = buf.length - 22; p >= minEocd; p--) {
    if (buf.readUInt32LE(p) === 0x06054b50) {
      eocdPos = p;
      break;
    }
  }
  if (eocdPos < 0) {
    throw new Error("无效的 .docx 文件：未找到 ZIP 目录尾记录");
  }
  const totalEntries = buf.readUInt16LE(eocdPos + 10);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);

  const map = new Map();
  let cursor = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (buf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("损坏的 .docx 文件：中央目录头签名错误");
    }
    const method = buf.readUInt16LE(cursor + 10);
    const compSize = buf.readUInt32LE(cursor + 20);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    cursor += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/")) continue;

    if (buf.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`损坏的 .docx 条目：${name}`);
    }
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const compSlice = buf.subarray(dataStart, dataStart + compSize);
    let rawData;
    if (method === 0) {
      rawData = Buffer.from(compSlice);
    } else if (method === 8) {
      rawData = zlib.inflateRawSync(compSlice);
    } else {
      throw new Error(`不支持的 ZIP 压缩方式 ${method}：${name}`);
    }
    map.set(name, rawData);
  }
  return map;
}

function splitBodyChildren(documentXml) {
  const bodyOpenMatch = documentXml.match(/<w:body\b[^>]*>/);
  const bodyCloseIdx = documentXml.lastIndexOf("</w:body>");
  if (!bodyOpenMatch || bodyCloseIdx < 0) {
    throw new Error("模板 word/document.xml 缺少 <w:body> 节点");
  }
  const bodyContentStart = bodyOpenMatch.index + bodyOpenMatch[0].length;
  const prefix = documentXml.slice(0, bodyContentStart);
  const inner = documentXml.slice(bodyContentStart, bodyCloseIdx);
  const suffix = documentXml.slice(bodyCloseIdx);

  const elements = [];
  let i = 0;
  const n = inner.length;

  const skipWhitespace = () => {
    while (i < n && /\s/.test(inner[i])) i += 1;
  };

  while (i < n) {
    skipWhitespace();
    if (i >= n) break;
    if (inner.startsWith("<!--", i)) {
      const end = inner.indexOf("-->", i + 4);
      i = end >= 0 ? end + 3 : n;
      continue;
    }
    if (inner[i] !== "<") {
      const nextLt = inner.indexOf("<", i);
      i = nextLt >= 0 ? nextLt : n;
      continue;
    }
    const start = i;
    let depth = 0;
    let rootTag = "";

    while (i < n) {
      if (inner.startsWith("<!--", i)) {
        const end = inner.indexOf("-->", i + 4);
        i = end >= 0 ? end + 3 : n;
        continue;
      }
      if (inner.startsWith("<![CDATA[", i)) {
        const end = inner.indexOf("]]>", i + 9);
        i = end >= 0 ? end + 3 : n;
        continue;
      }
      const lt = inner.indexOf("<", i);
      if (lt < 0) {
        i = n;
        break;
      }
      let gt = lt + 1;
      let quote = null;
      while (gt < n) {
        const ch = inner[gt];
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === ">") {
          break;
        }
        gt += 1;
      }
      if (gt >= n) {
        i = n;
        break;
      }
      const token = inner.slice(lt, gt + 1);
      i = gt + 1;

      if (token.startsWith("<?") || token.startsWith("<!")) {
        continue;
      }
      if (token.startsWith("</")) {
        depth -= 1;
        if (depth <= 0) break;
      } else if (token.endsWith("/>")) {
        if (depth === 0) {
          const tm = token.match(/^<([^\s/>]+)/);
          rootTag = tm ? tm[1] : "";
          break;
        }
      } else {
        if (depth === 0) {
          const tm = token.match(/^<([^\s/>]+)/);
          rootTag = tm ? tm[1] : "";
        }
        depth += 1;
      }
    }

    const xml = inner.slice(start, i);
    const styleMatch = xml.match(/<w:pStyle\b[^>]*w:val="([^"]+)"/);
    const hasSectPr = rootTag === "w:sectPr" || /<w:sectPr\b/.test(xml);
    const text = extractPlainTextFromXml(xml).replace(/\s+/g, " ").trim();
    elements.push({
      index: elements.length,
      tag: rootTag,
      styleId: styleMatch ? styleMatch[1] : "",
      hasSectPr,
      text,
      xml,
    });
  }

  return { prefix, elements, suffix };
}

function parseTemplateStyles(stylesXml) {
  const byName = new Map();
  const all = [];
  const styleRe = /<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g;
  let m;
  while ((m = styleRe.exec(stylesXml || "")) !== null) {
    const attrs = m[1];
    const body = m[2];
    const type = attrs.match(/w:type="([^"]+)"/)?.[1] || "";
    const styleId = attrs.match(/w:styleId="([^"]+)"/)?.[1] || "";
    const name = body.match(/<w:name\b[^>]*w:val="([^"]+)"/)?.[1] || "";
    if (!styleId) continue;
    all.push({ type, styleId, name });
    if (name) byName.set(name.toLowerCase(), styleId);
  }
  const pick = (...names) => {
    for (const nm of names) {
      const id = byName.get(nm.toLowerCase());
      if (id) return id;
    }
    return null;
  };
  return {
    all,
    mapped: {
      normal: pick("Normal", "正文") || "Normal",
      heading1: pick("heading 1", "标题 1") || "Heading1",
      heading2: pick("heading 2", "标题 2") || "Heading2",
      heading3: pick("heading 3", "标题 3") || "Heading3",
      heading4: pick("heading 4", "标题 4") || "Heading4",
      footnoteText: pick("footnote text", "脚注文本"),
      footnoteReference: pick("footnote reference", "脚注引用"),
    },
  };
}

function parsePageSetupFromDocument(documentXml) {
  const sectMatches = [...documentXml.matchAll(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/g)];
  if (sectMatches.length === 0) return null;
  const lastSect = sectMatches[sectMatches.length - 1][0];
  const pgSz = lastSect.match(/<w:pgSz\b([^>]*)\/>/)?.[1] || "";
  const pgMar = lastSect.match(/<w:pgMar\b([^>]*)\/>/)?.[1] || "";
  const numAttr = (src, key) => {
    const v = src.match(new RegExp(`w:${key}="(\\d+)"`))?.[1];
    return v ? Number(v) : null;
  };
  const toCm = (twips) => (twips ? Number(((twips / 1440) * 2.54).toFixed(2)) : null);
  const w = numAttr(pgSz, "w");
  const h = numAttr(pgSz, "h");
  const top = numAttr(pgMar, "top");
  const bottom = numAttr(pgMar, "bottom");
  const left = numAttr(pgMar, "left");
  const right = numAttr(pgMar, "right");
  return {
    sectionCount: sectMatches.length,
    pageWidthTwips: w,
    pageHeightTwips: h,
    marginsTwips: { top, bottom, left, right },
    marginsCm: { top: toCm(top), bottom: toCm(bottom), left: toCm(left), right: toCm(right) },
  };
}

export function inspectDocxTemplate(templatePath) {
  const absPath = path.resolve(templatePath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`模板文件不存在: ${absPath}`);
  }
  const entries = readZipEntries(fs.readFileSync(absPath));
  const docBuf = entries.get("word/document.xml");
  if (!docBuf) throw new Error("模板缺少 word/document.xml");
  const docXml = docBuf.toString("utf8");
  const stylesXml = entries.get("word/styles.xml")?.toString("utf8") || "";
  const styleInfo = parseTemplateStyles(stylesXml);
  const pageSetup = parsePageSetupFromDocument(docXml);
  const { elements } = splitBodyChildren(docXml);

  const visibleAnchors = elements
    .filter((el) => el.text || el.hasSectPr || el.tag !== "w:p")
    .map((el) => ({
      index: el.index,
      tag: el.tag,
      styleId: el.styleId || undefined,
      hasSectPr: el.hasSectPr || undefined,
      preview: el.text.slice(0, 90),
    }));

  return {
    ok: true,
    templatePath: absPath,
    fileCount: entries.size,
    hasFootnotesPart: entries.has("word/footnotes.xml"),
    hasMediaFiles: [...entries.keys()].filter((k) => k.startsWith("word/media/")),
    styleMap: styleInfo.mapped,
    pageSetup,
    totalBodyElements: elements.length,
    anchors: visibleAnchors,
  };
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
  {
    boldDefault = false,
    italicDefault = false,
    sizeHalfPt = null,
    eastAsiaFont = null,
    asciiFont = "Times New Roman",
    footnoteRefStyleId = "FootnoteReference",
    renderedFnIds = null,
  } = {},
) {
  const s = String(text || "");
  const runs = [];
  let i = 0;
  let buf = "";

  const flushBuf = () => {
    if (!buf) return;
    const rPrItems = [];
    if (eastAsiaFont) {
      rPrItems.push(
        `<w:rFonts w:ascii="${xmlEscape(asciiFont)}" w:hAnsi="${xmlEscape(asciiFont)}" w:eastAsia="${xmlEscape(eastAsiaFont)}"/>`,
      );
    }
    if (boldDefault) rPrItems.push("<w:b/><w:bCs/>");
    if (italicDefault) rPrItems.push("<w:i/><w:iCs/>");
    if (sizeHalfPt) rPrItems.push(`<w:sz w:val="${sizeHalfPt}"/><w:szCs w:val="${sizeHalfPt}"/>`);
    const rPr = rPrItems.length > 0 ? `<w:rPr>${rPrItems.join("")}</w:rPr>` : "";
    runs.push(`<w:r>${rPr}<w:t xml:space="preserve">${xmlEscape(buf)}</w:t></w:r>`);
    buf = "";
  };

  while (i < s.length) {
    if (s[i] === "[" && s[i + 1] === "^") {
      const end = s.indexOf("]", i + 2);
      if (end > i + 2) {
        const key = s.slice(i + 2, end).trim();
        const id = keyToWordId.get(key);
        if (id !== undefined) {
          flushBuf();
          if (renderedFnIds) renderedFnIds.add(id);
          runs.push(
            `<w:r><w:rPr><w:rStyle w:val="${xmlEscape(footnoteRefStyleId)}"/><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="${id}"/></w:r>`,
          );
          i = end + 1;
          continue;
        }
      }
    }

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
            asciiFont,
            footnoteRefStyleId,
            renderedFnIds,
          }),
        );
        i = end + 2;
        continue;
      }
    }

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
            asciiFont,
            footnoteRefStyleId,
            renderedFnIds,
          }),
        );
        i = end + 1;
        continue;
      }
    }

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

function buildThreeLineTableXml(block, keyToWordId, cfg, styleIds, renderedFnIds) {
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
        `<w:tc><w:tcPr><w:tcW w:w="${colWidth}" w:type="dxa"/><w:tcBorders>${topBorder}<w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>${bottomBorder}<w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/></w:tcBorders><w:vAlign w:val="center"/></w:tcPr><w:p><w:pPr><w:jc w:val="${isHeader ? "center" : "left"}"/><w:spacing w:before="60" w:after="60" w:line="260" w:lineRule="auto"/></w:pPr>${renderInlineRuns(val, keyToWordId, { boldDefault: isHeader, sizeHalfPt: cfg.footnoteSizeHalfPt + 2, eastAsiaFont: cfg.bodyEastAsiaFont, asciiFont: cfg.bodyAsciiFont, footnoteRefStyleId: styleIds.footnoteReference, renderedFnIds })}</w:p></w:tc>`,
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

function renderBlocksToWordXml(blocks, keyToWordId, cfg, styleIds, renderedFnIds, { explicitFormatting = false } = {}) {
  const parts = [];
  const spacingAttr =
    cfg.lineRule === "exact"
      ? `w:line="${cfg.lineTwips}" w:lineRule="exact"`
      : `w:line="${cfg.lineAutoVal}" w:lineRule="auto"`;

  for (const block of blocks) {
    if (block.type === "title") {
      parts.push(
        `<w:p><w:pPr><w:pStyle w:val="${xmlEscape(styleIds.title || "PaperTitle")}"/><w:jc w:val="center"/></w:pPr>${renderInlineRuns(block.text, keyToWordId, { boldDefault: explicitFormatting, sizeHalfPt: explicitFormatting ? cfg.titleSizeHalfPt : null, eastAsiaFont: explicitFormatting ? cfg.headingEastAsiaFont : null, asciiFont: cfg.bodyAsciiFont, footnoteRefStyleId: styleIds.footnoteReference, renderedFnIds })}</w:p>`,
      );
    } else if (block.type === "heading") {
      const lvl = block.level;
      const stId =
        lvl === 1
          ? styleIds.heading1
          : lvl === 2
            ? styleIds.heading2
            : lvl === 3
              ? styleIds.heading3
              : styleIds.heading4;
      const align = lvl === 1 ? cfg.h1Align || "left" : lvl === 2 ? cfg.h2Align || "left" : cfg.h3Align || "left";
      const sz = lvl === 1 ? cfg.h1SizeHalfPt : lvl === 2 ? cfg.h2SizeHalfPt : cfg.h3SizeHalfPt;
      const pPrExtra = explicitFormatting
        ? `<w:keepNext/><w:jc w:val="${align}"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:spacing w:before="${lvl === 1 ? 240 : 160}" w:after="${lvl === 1 ? 120 : 80}" ${spacingAttr}/>`
        : align !== "left"
          ? `<w:jc w:val="${align}"/>`
          : "";
      parts.push(
        `<w:p><w:pPr><w:pStyle w:val="${xmlEscape(stId)}"/>${pPrExtra}</w:pPr>${renderInlineRuns(block.text, keyToWordId, { boldDefault: explicitFormatting, sizeHalfPt: explicitFormatting ? sz : null, eastAsiaFont: explicitFormatting ? cfg.headingEastAsiaFont : null, asciiFont: cfg.bodyAsciiFont, footnoteRefStyleId: styleIds.footnoteReference, renderedFnIds })}</w:p>`,
      );
    } else if (block.type === "abstract" || block.type === "keywords") {
      const labelRun = `<w:r><w:rPr><w:rFonts w:ascii="${xmlEscape(cfg.bodyAsciiFont)}" w:hAnsi="${xmlEscape(cfg.bodyAsciiFont)}" w:eastAsia="${xmlEscape(cfg.headingEastAsiaFont)}"/><w:b/><w:sz w:val="${cfg.quoteSizeHalfPt}"/><w:szCs w:val="${cfg.quoteSizeHalfPt}"/></w:rPr><w:t xml:space="preserve">${xmlEscape(block.label)}</w:t></w:r>`;
      const contentRuns = renderInlineRuns(block.text, keyToWordId, {
        sizeHalfPt: cfg.quoteSizeHalfPt,
        eastAsiaFont: cfg.quoteEastAsiaFont,
        asciiFont: cfg.bodyAsciiFont,
        footnoteRefStyleId: styleIds.footnoteReference,
        renderedFnIds,
      });
      parts.push(
        `<w:p><w:pPr><w:ind w:left="210" w:right="210" w:firstLineChars="200" w:firstLine="400"/><w:spacing w:before="80" w:after="${block.type === "keywords" ? "200" : "80"}" w:line="280" w:lineRule="auto"/></w:pPr>${labelRun}${contentRuns}</w:p>`,
      );
    } else if (block.type === "quote") {
      for (const qLine of block.lines) {
        const pPr = explicitFormatting
          ? `<w:pStyle w:val="${xmlEscape(styleIds.normal)}"/><w:jc w:val="both"/><w:ind w:leftChars="200" w:left="420" w:rightChars="100" w:right="210" w:firstLineChars="200" w:firstLine="420"/><w:spacing w:before="80" w:after="80" ${spacingAttr}/>`
          : `<w:pStyle w:val="StatuteQuote"/>`;
        parts.push(
          `<w:p><w:pPr>${pPr}</w:pPr>${renderInlineRuns(qLine, keyToWordId, { sizeHalfPt: explicitFormatting ? cfg.quoteSizeHalfPt : null, eastAsiaFont: explicitFormatting ? cfg.quoteEastAsiaFont : null, asciiFont: cfg.bodyAsciiFont, footnoteRefStyleId: styleIds.footnoteReference, renderedFnIds })}</w:p>`,
        );
      }
    } else if (block.type === "table") {
      parts.push(buildThreeLineTableXml(block, keyToWordId, cfg, styleIds, renderedFnIds));
    } else if (block.type === "bibliography") {
      const pPr = explicitFormatting
        ? `<w:pStyle w:val="${xmlEscape(styleIds.normal)}"/><w:ind w:left="420" w:hanging="420" w:firstLine="0"/><w:spacing w:before="40" w:after="40" ${spacingAttr}/>`
        : `<w:pStyle w:val="Bibliography"/>`;
      parts.push(
        `<w:p><w:pPr>${pPr}</w:pPr>${renderInlineRuns(block.text, keyToWordId, { sizeHalfPt: explicitFormatting ? cfg.bodySizeHalfPt : null, eastAsiaFont: explicitFormatting ? cfg.bodyEastAsiaFont : null, asciiFont: cfg.bodyAsciiFont, footnoteRefStyleId: styleIds.footnoteReference, renderedFnIds })}</w:p>`,
      );
    } else if (block.type === "list_item") {
      parts.push(
        `<w:p><w:pPr><w:pStyle w:val="${xmlEscape(styleIds.normal)}"/><w:ind w:left="420" w:hanging="210" w:firstLine="0"/><w:spacing w:before="0" w:after="0" ${spacingAttr}/></w:pPr>${renderInlineRuns(`${block.prefix}${block.text}`, keyToWordId, { sizeHalfPt: explicitFormatting ? cfg.bodySizeHalfPt : null, eastAsiaFont: explicitFormatting ? cfg.bodyEastAsiaFont : null, asciiFont: cfg.bodyAsciiFont, footnoteRefStyleId: styleIds.footnoteReference, renderedFnIds })}</w:p>`,
      );
    } else if (block.type === "paragraph") {
      const pPr = explicitFormatting
        ? `<w:pStyle w:val="${xmlEscape(styleIds.normal)}"/><w:jc w:val="both"/><w:ind w:firstLineChars="200" w:firstLine="420"/><w:spacing w:before="0" w:after="0" ${spacingAttr}/>`
        : `<w:pStyle w:val="${xmlEscape(styleIds.normal)}"/>`;
      parts.push(
        `<w:p><w:pPr>${pPr}</w:pPr>${renderInlineRuns(block.text, keyToWordId, { sizeHalfPt: explicitFormatting ? cfg.bodySizeHalfPt : null, eastAsiaFont: explicitFormatting ? cfg.bodyEastAsiaFont : null, asciiFont: cfg.bodyAsciiFont, footnoteRefStyleId: styleIds.footnoteReference, renderedFnIds })}</w:p>`,
      );
    }
  }
  return parts;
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
    <w:pPr><w:keepNext/><w:jc w:val="${xmlEscape(cfg.h1Align || "left")}"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:spacing w:before="240" w:after="120" w:line="300" w:lineRule="auto"/><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:rFonts w:ascii="${xmlEscape(cfg.bodyAsciiFont)}" w:hAnsi="${xmlEscape(cfg.bodyAsciiFont)}" w:eastAsia="${xmlEscape(cfg.headingEastAsiaFont)}"/><w:b/><w:sz w:val="${cfg.h1SizeHalfPt}"/><w:szCs w:val="${cfg.h1SizeHalfPt}"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:jc w:val="${xmlEscape(cfg.h2Align || "left")}"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:spacing w:before="180" w:after="80" w:line="280" w:lineRule="auto"/><w:outlineLvl w:val="1"/></w:pPr>
    <w:rPr><w:rFonts w:ascii="${xmlEscape(cfg.bodyAsciiFont)}" w:hAnsi="${xmlEscape(cfg.bodyAsciiFont)}" w:eastAsia="${xmlEscape(cfg.headingEastAsiaFont)}"/><w:b/><w:sz w:val="${cfg.h2SizeHalfPt}"/><w:szCs w:val="${cfg.h2SizeHalfPt}"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:keepNext/><w:jc w:val="${xmlEscape(cfg.h3Align || "left")}"/><w:ind w:firstLineChars="200" w:firstLine="420"/><w:spacing w:before="120" w:after="60" w:line="280" w:lineRule="auto"/><w:outlineLvl w:val="2"/></w:pPr>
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

function buildFootnotesXml(footnotes, cfg, { footnoteTextStyleId = "FootnoteText", footnoteRefStyleId = "FootnoteReference" } = {}) {
  const fnNodes = footnotes
    .map((fn) => {
      const textRuns = renderInlineRuns(fn.text, new Map(), {
        sizeHalfPt: cfg.footnoteSizeHalfPt,
        eastAsiaFont: cfg.bodyEastAsiaFont,
        asciiFont: cfg.bodyAsciiFont,
        footnoteRefStyleId,
      });
      return `  <w:footnote w:id="${fn.id}">
    <w:p>
      <w:pPr><w:pStyle w:val="${xmlEscape(footnoteTextStyleId)}"/></w:pPr>
      <w:r><w:rPr><w:rStyle w:val="${xmlEscape(footnoteRefStyleId)}"/></w:rPr><w:footnoteRef/></w:r>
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
  <w:updateFields w:val="true"/>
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

function replaceParagraphTextPreservingStyle(
  pXml,
  newText,
  { runs = null, clearHintColor = true, spacing = null, indent = null } = {},
) {
  const openTag = pXml.match(/^<w:p\b[^>]*>/)?.[0] || "<w:p>";
  let pPr = pXml.match(/<w:pPr\b[\s\S]*?<\/w:pPr>/)?.[0] || "";
  if (clearHintColor) {
    pPr = pPr.replace(/<w:color\b[^>]*w:val="0000FF"[^>]*\/>/gi, `<w:color w:val="000000"/>`);
  }
  if (spacing && typeof spacing === "object") {
    const attrs = [];
    if (spacing.before != null) attrs.push(`w:before="${spacing.before}"`);
    if (spacing.after != null) attrs.push(`w:after="${spacing.after}"`);
    if (spacing.line != null) attrs.push(`w:line="${spacing.line}" w:lineRule="${xmlEscape(spacing.lineRule || "auto")}"`);
    const tag = `<w:spacing ${attrs.join(" ")}/>`;
    if (/<w:spacing\b[^>]*\/>/.test(pPr)) {
      pPr = pPr.replace(/<w:spacing\b[^>]*\/>/, tag);
    } else if (pPr) {
      pPr = pPr.replace(/<w:pPr\b[^>]*>/, (m) => `${m}${tag}`);
    } else {
      pPr = `<w:pPr>${tag}</w:pPr>`;
    }
  }
  if (indent && typeof indent === "object") {
    const attrs = [];
    if (indent.left != null) attrs.push(`w:left="${indent.left}"`);
    if (indent.right != null) attrs.push(`w:right="${indent.right}"`);
    if (indent.firstLine != null) attrs.push(`w:firstLine="${indent.firstLine}"`);
    if (indent.firstLineChars != null) attrs.push(`w:firstLineChars="${indent.firstLineChars}"`);
    const tag = `<w:ind ${attrs.join(" ")}/>`;
    if (/<w:ind\b[^>]*\/>/.test(pPr)) {
      pPr = pPr.replace(/<w:ind\b[^>]*\/>/, tag);
    } else if (pPr) {
      pPr = pPr.replace(/<w:pPr\b[^>]*>/, (m) => `${m}${tag}`);
    } else {
      pPr = `<w:pPr>${tag}</w:pPr>`;
    }
  }
  if (Array.isArray(runs)) {
    if (runs.length === 0) {
      return `${openTag}${pPr}</w:p>`;
    }
    const rendered = runs
      .map((r) => {
        const items = [];
        if (r.asciiFont || r.eastAsiaFont) {
          const asc = r.asciiFont || "Times New Roman";
          const ea = r.eastAsiaFont || "宋体";
          const cs = r.csFont || asc;
          const hint = r.eastAsiaHint ? ' w:hint="eastAsia"' : "";
          items.push(
            `<w:rFonts${hint} w:ascii="${xmlEscape(asc)}" w:hAnsi="${xmlEscape(asc)}" w:eastAsia="${xmlEscape(ea)}" w:cs="${xmlEscape(cs)}"/>`,
          );
        }
        if (r.bold) items.push("<w:b/><w:bCs/>");
        if (r.italic) items.push("<w:i/><w:iCs/>");
        if (r.spacingTwips != null) items.push(`<w:spacing w:val="${r.spacingTwips}"/>`);
        if (r.underline) items.push(`<w:u w:val="single"/>`);
        if (r.sizeHalfPt) items.push(`<w:sz w:val="${r.sizeHalfPt}"/><w:szCs w:val="${r.sizeHalfPt}"/>`);
        items.push(`<w:color w:val="${xmlEscape(r.color || "000000")}"/>`);
        return `<w:r><w:rPr>${items.join("")}</w:rPr><w:t xml:space="preserve">${xmlEscape(r.text ?? "")}</w:t></w:r>`;
      })
      .join("");
    return `${openTag}${pPr}${rendered}</w:p>`;
  }
  if (newText === "") {
    return `${openTag}${pPr}</w:p>`;
  }
  let firstRPr = pXml.match(/<w:rPr\b[\s\S]*?<\/w:rPr>/)?.[0] || "";
  if (clearHintColor && firstRPr) {
    firstRPr = firstRPr.replace(/<w:color\b[^>]*w:val="0000FF"[^>]*\/>/gi, `<w:color w:val="000000"/>`);
  }
  return `${openTag}${pPr}<w:r>${firstRPr}<w:t xml:space="preserve">${xmlEscape(newText)}</w:t></w:r></w:p>`;
}

function renderCoverTableCellRun(spec) {
  if (!spec || spec.text === undefined || spec.text === null || spec.text === "") {
    return "";
  }
  const asc = spec.asciiFont || spec.eastAsiaFont || "宋体";
  const ea = spec.eastAsiaFont || "宋体";
  const cs = spec.csFont || asc;
  const items = [
    `<w:rFonts w:hint="eastAsia" w:ascii="${xmlEscape(asc)}" w:hAnsi="${xmlEscape(asc)}" w:eastAsia="${xmlEscape(ea)}" w:cs="${xmlEscape(cs)}"/>`,
  ];
  if (spec.bold) items.push("<w:b/><w:bCs/>");
  if (spec.italic) items.push("<w:i/><w:iCs/>");
  if (spec.spacingTwips != null) items.push(`<w:spacing w:val="${spec.spacingTwips}"/>`);
  if (spec.sizeHalfPt) items.push(`<w:sz w:val="${spec.sizeHalfPt}"/><w:szCs w:val="${spec.sizeHalfPt}"/>`);
  items.push(`<w:color w:val="${xmlEscape(spec.color || "000000")}"/>`);
  return `<w:r><w:rPr>${items.join("")}</w:rPr><w:t xml:space="preserve">${xmlEscape(spec.text)}</w:t></w:r>`;
}

function buildCoverTableXml(spec) {
  const colWidths = Array.isArray(spec.colWidths) && spec.colWidths.length >= 2 ? spec.colWidths : [1520, 3600];
  const totalWidth = colWidths.reduce((sum, w) => sum + Number(w || 0), 0);
  const indentTwips = Number(spec.indentTwips || 0);
  const defaultRowHeight = Number(spec.rowHeightTwips || 600);
  const borderSz = Number(spec.borderSz || 6);
  const cellPadBottom = Number(spec.cellPadBottom ?? 40);
  const cellPadTop = Number(spec.cellPadTop ?? 40);

  const gridCols = colWidths.map((w) => `<w:gridCol w:w="${w}"/>`).join("");
  const rowsXml = (spec.rows || [])
    .map((row) => {
      const rowHeight = Number(row.heightTwips || defaultRowHeight);
      const cells = Array.isArray(row.cells) ? row.cells : [row.label || {}, row.value || {}];
      const tcXml = cells
        .map((cell, ci) => {
          const width = colWidths[ci] ?? colWidths[colWidths.length - 1];
          const align = cell.align || (ci === 0 ? "left" : "center");
          const vAlign = cell.vAlign || "bottom";
          const bdr = cell.bottomBorder
            ? `<w:tcBorders><w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:bottom w:val="single" w:sz="${borderSz}" w:space="0" w:color="000000"/></w:tcBorders>`
            : `<w:tcBorders><w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/></w:tcBorders>`;
          const runXml = Array.isArray(cell.runs)
            ? cell.runs.map((r) => renderCoverTableCellRun(r)).join("")
            : renderCoverTableCellRun(cell);
          const pAfter = cell.afterTwips ?? 20;
          return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${bdr}<w:vAlign w:val="${xmlEscape(vAlign)}"/></w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="${pAfter}" w:line="240" w:lineRule="auto"/><w:ind w:left="0" w:right="0" w:firstLine="0" w:firstLineChars="0"/><w:jc w:val="${xmlEscape(align)}"/></w:pPr>${runXml}</w:p></w:tc>`;
        })
        .join("");
      return `<w:tr><w:trPr><w:trHeight w:val="${rowHeight}" w:hRule="atLeast"/></w:trPr>${tcXml}</w:tr>`;
    })
    .join("");

  const tablePosXml =
    spec.align === "center"
      ? `<w:jc w:val="center"/>`
      : `<w:tblInd w:w="${indentTwips}" w:type="dxa"/>`;

  return `<w:tbl><w:tblPr><w:tblW w:w="${totalWidth}" w:type="dxa"/>${tablePosXml}<w:tblBorders><w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/><w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/></w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="${cellPadTop}" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="${cellPadBottom}" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${gridCols}</w:tblGrid>${rowsXml}</w:tbl>`;
}

function ensureTemplateFootnoteInfra(entries, footnotesXml, cfg, styleIds) {
  entries.set("word/footnotes.xml", Buffer.from(footnotesXml, "utf8"));

  // 注册 Content_Types
  const ctKey = "[Content_Types].xml";
  let ctXml = entries.get(ctKey)?.toString("utf8") || "";
  if (ctXml && !/PartName="\/word\/footnotes\.xml"/i.test(ctXml)) {
    const override = `  <Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>\n`;
    ctXml = ctXml.replace(/<\/Types>\s*$/, `${override}</Types>`);
    entries.set(ctKey, Buffer.from(ctXml, "utf8"));
  }

  // 注册 document.xml.rels
  const relsKey = "word/_rels/document.xml.rels";
  let relsXml = entries.get(relsKey)?.toString("utf8") || "";
  if (relsXml && !/relationships\/footnotes"/i.test(relsXml)) {
    const ids = [...relsXml.matchAll(/Id="rId(\d+)"/g)].map((m) => Number(m[1]));
    const nextId = (ids.length > 0 ? Math.max(...ids) : 0) + 1;
    const rel = `  <Relationship Id="rId${nextId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/>\n`;
    relsXml = relsXml.replace(/<\/Relationships>\s*$/, `${rel}</Relationships>`);
    entries.set(relsKey, Buffer.from(relsXml, "utf8"));
  }

  // 补齐 styles.xml 缺失的脚注样式
  const stylesKey = "word/styles.xml";
  let stylesXml = entries.get(stylesKey)?.toString("utf8") || "";
  if (stylesXml) {
    let added = "";
    if (!styleIds.existedFootnoteText) {
      added += `  <w:style w:type="paragraph" w:styleId="${xmlEscape(styleIds.footnoteText)}"><w:name w:val="footnote text"/><w:pPr><w:jc w:val="both"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:spacing w:before="0" w:after="40" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="${xmlEscape(cfg.bodyAsciiFont)}" w:hAnsi="${xmlEscape(cfg.bodyAsciiFont)}" w:eastAsia="${xmlEscape(cfg.bodyEastAsiaFont)}"/><w:sz w:val="${cfg.footnoteSizeHalfPt}"/><w:szCs w:val="${cfg.footnoteSizeHalfPt}"/></w:rPr></w:style>\n`;
    }
    if (!styleIds.existedFootnoteReference) {
      added += `  <w:style w:type="character" w:styleId="${xmlEscape(styleIds.footnoteReference)}"><w:name w:val="footnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>\n`;
    }
    if (added) {
      stylesXml = stylesXml.replace(/<\/w:styles>\s*$/, `${added}</w:styles>`);
      entries.set(stylesKey, Buffer.from(stylesXml, "utf8"));
    }
  }

  // 更新 settings.xml 脚注编号策略与自动更新目录域
  const settingsKey = "word/settings.xml";
  const numFmt = cfg.footnoteFmt === "decimal" ? "decimal" : "decimalEnclosedCircle";
  const numRestart = cfg.footnoteRestart === "continuous" ? "continuous" : "eachPage";
  const footnotePrBlock = `<w:footnotePr><w:numFmt w:val="${numFmt}"/><w:numRestart w:val="${numRestart}"/><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>`;
  let settingsXml = entries.get(settingsKey)?.toString("utf8") || "";
  if (settingsXml) {
    if (/<w:footnotePr\b[\s\S]*?<\/w:footnotePr>/.test(settingsXml)) {
      settingsXml = settingsXml.replace(/<w:footnotePr\b[\s\S]*?<\/w:footnotePr>/, footnotePrBlock);
    } else {
      settingsXml = settingsXml.replace(/<\/w:settings>\s*$/, `  ${footnotePrBlock}\n</w:settings>`);
    }
    if (!/<w:updateFields\b/.test(settingsXml)) {
      settingsXml = settingsXml.replace(/<\/w:settings>\s*$/, `  <w:updateFields w:val="true"/>\n</w:settings>`);
    }
    entries.set(settingsKey, Buffer.from(settingsXml, "utf8"));
  } else {
    entries.set(settingsKey, Buffer.from(buildSettingsXml(cfg), "utf8"));
  }
}

export function buildDocxFromTemplateBuffer(markdown, templateBuffer, options = {}) {
  const presetName = options.preset || "thesis";
  if (!PRESETS[presetName]) {
    throw new Error(`不支持的排版预设: ${presetName}，支持 journal 或 thesis`);
  }
  const entries = readZipEntries(templateBuffer);
  const docBuf = entries.get("word/document.xml");
  if (!docBuf) throw new Error("模板缺少 word/document.xml");
  const docXml = docBuf.toString("utf8");
  const stylesXml = entries.get("word/styles.xml")?.toString("utf8") || "";
  const templateStyleInfo = parseTemplateStyles(stylesXml);
  const templatePage = parsePageSetupFromDocument(docXml);

  const cfg = {
    ...PRESETS[presetName],
    ...(templatePage?.pageWidthTwips ? { pageWidthTwips: templatePage.pageWidthTwips } : {}),
    ...(templatePage?.pageHeightTwips ? { pageHeightTwips: templatePage.pageHeightTwips } : {}),
    ...(templatePage?.marginsTwips?.left ? { marginLeft: templatePage.marginsTwips.left } : {}),
    ...(templatePage?.marginsTwips?.right ? { marginRight: templatePage.marginsTwips.right } : {}),
    ...(templatePage?.marginsTwips?.top ? { marginTop: templatePage.marginsTwips.top } : {}),
    ...(templatePage?.marginsTwips?.bottom ? { marginBottom: templatePage.marginsTwips.bottom } : {}),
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

  const tmap = options.templateMap || {};
  const skipFrontMatter = tmap.skipFrontMatter !== false;
  const blocksToInject = skipFrontMatter
    ? parsed.blocks.filter((b) => b.type !== "title" && b.type !== "abstract" && b.type !== "keywords")
    : parsed.blocks;

  const styleIds = {
    normal: tmap.styleIds?.normal || templateStyleInfo.mapped.normal,
    title: tmap.styleIds?.title || templateStyleInfo.mapped.heading1,
    heading1: tmap.styleIds?.heading1 || templateStyleInfo.mapped.heading1,
    heading2: tmap.styleIds?.heading2 || templateStyleInfo.mapped.heading2,
    heading3: tmap.styleIds?.heading3 || templateStyleInfo.mapped.heading3,
    heading4: tmap.styleIds?.heading4 || templateStyleInfo.mapped.heading4,
    footnoteText: templateStyleInfo.mapped.footnoteText || "FootnoteText",
    footnoteReference: templateStyleInfo.mapped.footnoteReference || "FootnoteReference",
    existedFootnoteText: Boolean(templateStyleInfo.mapped.footnoteText),
    existedFootnoteReference: Boolean(templateStyleInfo.mapped.footnoteReference),
  };

  const renderedFnIds = new Set();
  const injectedXmlParts = renderBlocksToWordXml(blocksToInject, parsed.keyToWordId, cfg, styleIds, renderedFnIds, {
    explicitFormatting: true,
  });

  // 如正文跳过摘要/标题但它们含脚注，则报错提示把脚注放正文或设 skipFrontMatter=false
  const missingRendered = parsed.footnotes.filter((f) => !renderedFnIds.has(f.id));
  if (missingRendered.length > 0) {
    throw new Error(
      `模板注入校验失败：脚注 ${missingRendered.map((f) => `[^${f.key}]`).join(", ")} 位于被跳过的标题/摘要区而未渲染到正文，请移入正文或在 template-map 中设置 skipFrontMatter: false`,
    );
  }

  const { prefix, elements, suffix } = splitBodyChildren(docXml);
  const working = elements.map((el) => ({ ...el }));

  // 1. 按索引更新封面/摘要/关键词等模板段落，保留原段落字体字号样式
  if (Array.isArray(tmap.paragraphUpdates)) {
    for (const upd of tmap.paragraphUpdates) {
      const idx = Number(upd.index);
      if (!Number.isInteger(idx) || idx < 0 || idx >= working.length) {
        throw new Error(`template-map 中 paragraphUpdates 索引越界: ${upd.index}`);
      }
      if (working[idx].tag !== "w:p") {
        throw new Error(`template-map 中索引 ${idx} 不是段落节点，实际为 ${working[idx].tag}`);
      }
      working[idx].xml = replaceParagraphTextPreservingStyle(working[idx].xml, upd.text, {
        runs: upd.runs ?? null,
        clearHintColor: upd.clearHintColor !== false,
        spacing: upd.spacing || null,
        indent: upd.indent || null,
      });
      working[idx].text = Array.isArray(upd.runs)
        ? upd.runs.map((r) => String(r.text || "")).join("")
        : String(upd.text || "");
    }
  }

  // 1.5 按区间替换为无边框封面底线表格
  const tableReplaceMap = new Map();
  const tableSkipSet = new Set();
  if (Array.isArray(tmap.tableReplacements)) {
    for (const tr of tmap.tableReplacements) {
      const rs = Number(tr.startIndex);
      const re = Number(tr.endIndex ?? tr.startIndex);
      if (!Number.isInteger(rs) || !Number.isInteger(re) || rs < 0 || re < rs || re >= working.length) {
        throw new Error(`template-map 中 tableReplacements 区间越界: [${tr.startIndex}, ${tr.endIndex}]`);
      }
      for (let k = rs; k <= re; k++) {
        if (working[k].hasSectPr) {
          throw new Error(`template-map 中 tableReplacements 区间 [${rs}, ${re}] 包含分节符节点 ${k}`);
        }
      }
      tableReplaceMap.set(rs, buildCoverTableXml(tr));
      for (let k = rs + 1; k <= re; k++) {
        tableSkipSet.add(k);
      }
    }
  }

  // 2. 按文本匹配更新段落内容
  if (Array.isArray(tmap.textReplacements)) {
    for (const rep of tmap.textReplacements) {
      const findStr = String(rep.find || "");
      if (!findStr) continue;
      let matched = 0;
      for (const el of working) {
        if (el.tag === "w:p" && el.text.includes(findStr)) {
          const nextText = el.text.split(findStr).join(String(rep.replace ?? ""));
          el.xml = replaceParagraphTextPreservingStyle(el.xml, nextText);
          el.text = nextText;
          matched += 1;
          if (!rep.replaceAll) break;
        }
      }
      if (matched === 0 && rep.required) {
        throw new Error(`template-map 未找到必需的替换锚点文本: "${findStr}"`);
      }
    }
  }

  const isTocParagraph = (el) => /PAGEREF|TOC\s+\\o/.test(el.xml);
  const matchesAnchor = (el, query) => {
    if (isTocParagraph(el)) return false;
    const q = String(query || "").trim();
    if (!q) return false;
    if (el.text.includes(q)) return true;
    const compactText = el.text.replace(/\s+/g, "");
    const compactQ = q.replace(/\s+/g, "");
    return Boolean(compactQ) && compactText.includes(compactQ);
  };

  // 3. 定位正文注入区间
  let bodyStart = -1;
  let bodyEnd = -1;
  const placeholderIdx = working.findIndex((el) => el.text.includes("{{BODY}}"));
  if (tmap.bodyRange) {
    const br = tmap.bodyRange;
    if (Number.isInteger(br.startIndex) && Number.isInteger(br.endIndex)) {
      bodyStart = br.startIndex;
      bodyEnd = br.endIndex;
    } else if (br.startText) {
      bodyStart = working.findIndex((el) => matchesAnchor(el, br.startText));
      if (bodyStart < 0) throw new Error(`template-map 未找到 bodyRange.startText: "${br.startText}"`);
      if (br.endText) {
        const endPos = working.findIndex((el, i) => i > bodyStart && matchesAnchor(el, br.endText));
        if (endPos < 0) throw new Error(`template-map 未找到 bodyRange.endText: "${br.endText}"`);
        bodyEnd = endPos - 1;
      } else {
        const lastSectIdx = working.findIndex((el, i) => i > bodyStart && el.tag === "w:sectPr");
        bodyEnd = lastSectIdx > 0 ? lastSectIdx - 1 : working.length - 1;
      }
    }
  } else if (placeholderIdx >= 0) {
    bodyStart = placeholderIdx;
    bodyEnd = placeholderIdx;
  } else {
    // 默认插入在文档末尾 <w:sectPr> 之前
    const lastSectIdx = working.findLastIndex((el) => el.tag === "w:sectPr");
    bodyStart = lastSectIdx >= 0 ? lastSectIdx : working.length;
    bodyEnd = bodyStart - 1;
  }

  if (bodyStart < 0 || bodyStart > working.length || bodyEnd >= working.length || bodyEnd < bodyStart - 1) {
    throw new Error(`无效的模板正文注入区间: [${bodyStart}, ${bodyEnd}]`);
  }

  // 构造删除集合，绝不误删末尾 w:sectPr
  const removeSet = new Set();
  if (Array.isArray(tmap.removeRanges)) {
    for (const rr of tmap.removeRanges) {
      let rs = Number.isInteger(rr.startIndex) ? rr.startIndex : -1;
      let re = Number.isInteger(rr.endIndex) ? rr.endIndex : -1;
      if (rs < 0 && rr.startText) {
        rs = working.findIndex((el) => matchesAnchor(el, rr.startText));
      }
      if (rs >= 0) {
        if (re < 0 && rr.endText) {
          const ep = working.findIndex((el, i) => i >= rs && matchesAnchor(el, rr.endText));
          re = ep >= 0 ? ep : rs;
        }
        if (re < 0) {
          const lastSectIdx = working.findLastIndex((el) => el.tag === "w:sectPr");
          re = lastSectIdx > rs ? lastSectIdx - 1 : working.length - 1;
        }
        for (let k = rs; k <= re && k < working.length; k++) {
          if (working[k].tag !== "w:sectPr") removeSet.add(k);
        }
      }
    }
  }

  const finalXmlList = [];
  let inserted = false;
  for (let i = 0; i < working.length; i++) {
    if (i === bodyStart && !inserted) {
      finalXmlList.push(...injectedXmlParts);
      inserted = true;
    }
    if (i >= bodyStart && i <= bodyEnd) {
      if (working[i].tag === "w:sectPr") finalXmlList.push(working[i].xml);
      continue;
    }
    if (removeSet.has(i) || tableSkipSet.has(i)) continue;
    if (tableReplaceMap.has(i)) {
      finalXmlList.push(tableReplaceMap.get(i));
      continue;
    }
    finalXmlList.push(working[i].xml);
  }
  if (!inserted) {
    finalXmlList.push(...injectedXmlParts);
  }

  const nextDocXml = `${prefix}\n${finalXmlList.join("\n")}\n${suffix}`;
  entries.set("word/document.xml", Buffer.from(nextDocXml, "utf8"));

  const footnotesXml = buildFootnotesXml(parsed.footnotes, cfg, {
    footnoteTextStyleId: styleIds.footnoteText,
    footnoteRefStyleId: styleIds.footnoteReference,
  });
  ensureTemplateFootnoteInfra(entries, footnotesXml, cfg, styleIds);

  const zipEntries = [...entries.entries()].map(([name, data]) => ({ name, data }));
  const zipBuffer = buildZipBuffer(zipEntries);

  return {
    buffer: zipBuffer,
    meta: {
      mode: "template_inject",
      preset: presetName,
      title: parsed.title,
      injectedBlockCount: blocksToInject.length,
      footnoteCount: parsed.footnotes.length,
      footnoteRestart: cfg.footnoteRestart,
      footnoteFmt: cfg.footnoteFmt,
      bodyRange: { startIndex: bodyStart, endIndex: bodyEnd },
      resolvedStyleIds: {
        normal: styleIds.normal,
        heading1: styleIds.heading1,
        heading2: styleIds.heading2,
        heading3: styleIds.heading3,
        footnoteText: styleIds.footnoteText,
        footnoteReference: styleIds.footnoteReference,
      },
      pendingCount: parsed.pendingMarkers.length,
      draftMode: Boolean(options.allowDraft && parsed.pendingMarkers.length > 0),
      warnings: parsed.warnings.length > 0 ? parsed.warnings : undefined,
    },
  };
}

function buildDocumentXml(parsed, cfg, renderedFnIds) {
  const numFmt = cfg.footnoteFmt === "decimal" ? "decimal" : "decimalEnclosedCircle";
  const numRestart = cfg.footnoteRestart === "continuous" ? "continuous" : "eachPage";
  const styleIds = {
    normal: "Normal",
    title: "PaperTitle",
    heading1: "Heading1",
    heading2: "Heading2",
    heading3: "Heading3",
    heading4: "Heading4",
    footnoteText: "FootnoteText",
    footnoteReference: "FootnoteReference",
  };
  const bodyParts = renderBlocksToWordXml(parsed.blocks, parsed.keyToWordId, cfg, styleIds, renderedFnIds, {
    explicitFormatting: false,
  });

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
  if (options.templateBuffer) {
    return buildDocxFromTemplateBuffer(markdown, options.templateBuffer, options);
  }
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
      mode: "standalone",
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
  const templateBuffer = options.templatePath ? fs.readFileSync(path.resolve(options.templatePath)) : undefined;
  const { buffer, meta } = buildDocxBuffer(markdown, { ...options, templateBuffer });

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
    templatePath: options.templatePath ? path.resolve(options.templatePath) : undefined,
    sizeBytes: buffer.length,
    ...meta,
  };
}

function parseCli(argv) {
  const opts = {
    input: null,
    out: null,
    inspectTemplate: null,
    templatePath: null,
    templateMapPath: null,
    preset: undefined,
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
    else if (a === "--inspect-template") opts.inspectTemplate = argv[++i];
    else if (a === "--template") opts.templatePath = argv[++i];
    else if (a === "--template-map") opts.templateMapPath = argv[++i];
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
  if (opts.help) {
    console.log(USAGE);
    process.exit(0);
  }
  if (opts.inspectTemplate) {
    try {
      const info = inspectDocxTemplate(opts.inspectTemplate);
      console.log(JSON.stringify(info, null, 2));
      process.exit(0);
    } catch (err) {
      console.error(JSON.stringify({ ok: false, error: err.message }, null, 2));
      process.exit(1);
    }
  }
  if (!opts.input || !opts.out) {
    console.log(USAGE);
    process.exit(2);
  }
  try {
    const styleConfig = opts.styleConfigPath
      ? JSON.parse(decodeBufferSmart(fs.readFileSync(path.resolve(opts.styleConfigPath))))
      : undefined;
    const templateMap = opts.templateMapPath
      ? JSON.parse(decodeBufferSmart(fs.readFileSync(path.resolve(opts.templateMapPath))))
      : undefined;
    const effectivePreset = opts.preset || (opts.templatePath ? "thesis" : "journal");
    const res = exportMarkdownToDocx(opts.input, opts.out, {
      preset: effectivePreset,
      templatePath: opts.templatePath,
      templateMap,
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
        `[OK] 已导出 Word 文档: ${res.outputPath} (${res.sizeBytes} bytes, 模式=${res.mode}, 预设=${res.preset}, 真实脚注=${res.footnoteCount} 条, 编号=${res.footnoteRestart}/${res.footnoteFmt})`,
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
