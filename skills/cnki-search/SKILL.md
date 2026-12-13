---
name: cnki-search
description: Use when searching Chinese academic papers, law journal articles, or theses on CNKI (中国知网, kns.cnki.net), filtering by CSSCI, PKU Core (北大核心), AMI, or CLSCI law journals, extracting full metadata and DOI-free GB/T 7714 or Chinese legal citations, exporting RIS/BibTeX for Zotero, inspecting journal impact factors and recent tables of contents via CNKI Navi, or downloading verified PDF/CAJ full texts via browser automation.
---

# 中国知网 (CNKI) 浏览器自动化检索技能

**前置运行时依赖**：Node.js ≥ 18 与已安装并完成首次 Onboarding 的 **ego lite**（提供 `ego-browser` CLI；无需额外安装 `ego-browser` Skill）。支持 **macOS 与 Windows**。推荐选配 **`zotero-mcp`**（未安装时自动导出标准 `.ris`/`.bib` 文件）。

## 概述

通过统一跨平台脚本 `scripts/cnki.mjs` 驱动 `ego-browser` 操作中国知网（`kns.cnki.net` / `navi.cnki.net`），覆盖环境自检、机构/个人登录态检查与手动登录移交、学术期刊与学位论文高级检索（含 CSSCI/北大核心/CLSCI 22 刊筛选）、详情元数据与去 DOI 引文生成、RIS/BibTeX 导出、期刊影响因子与目录查询以及带 `%PDF-` 验真的全文下载。

## 核心红线（环境、登录与核验边界）

1. **先检环境**：首次使用或报错时先运行 `doctor`。若返回 `actionRequired: "INSTALL_EGO_LITE"` / `"UPGRADE_EGO_LITE"` / `"UNSUPPORTED_PLATFORM"`，停止自动化并按 [references/setup-ego-lite.md](./references/setup-ego-lite.md) 引导用户安装或升级 `ego lite`。
2. **手动登录与机构态识别**：检索前运行 `login-check --keep-space`。知网同时支持**高校/机构 IP 认证**与**个人账号登录**；当两者均未检测到或触发滑块时，脚本自动调用 `task.handOff()` 移交控制权，**立即停止并提示用户手动完成登录或滑块验证**，严禁代填凭据或绕过验证码。
3. **同会话连贯操作**：知网详情页 URL 含会话签名（`v=...`），检索、提取详情与 PDF 下载应通过 `--keep-space` 和 `--space-id <ID>` 在同一任务空间内连续完成，结束后务必执行 `close --space-id <ID>`。
4. **引文与 PDF 双重验真**：所有输出引文自动清除 DOI 字段（`DOI:` / `doi.org`）；下载 PDF 时脚本强制校验文件头 `%PDF-`，自动删除并报告未授权导致的 HTML 拦截页。

## 快速命令参考

将 `<skill-dir>` 替换为本技能 `SKILL.md` 所在目录（macOS 与 Windows 通用；运行 `--help` 查看完整参数）：

| 场景 | 命令 |
| :--- | :--- |
| 环境与 `zotero-mcp` 自检 | `node "<skill-dir>/scripts/cnki.mjs" doctor` |
| 检查并自动后台启动 Zotero | `node "<skill-dir>/scripts/cnki.mjs" ensure-zotero` |
| 检查知网机构/个人登录态 | `node "<skill-dir>/scripts/cnki.mjs" login-check --keep-space` |
| 手动登录/过滑块后复核 | `node "<skill-dir>/scripts/cnki.mjs" wait-login --space-id <ID>` |
| 法学核心期刊检索（CSSCI+CLSCI） | `node "<skill-dir>/scripts/cnki.mjs" search --space-id <ID> --keep-space --type journal --q "法教义学" --field TKA --source CSSCI --clsci --year-from 2021 --sort cite-desc --limit 15 --out "<绝对路径>/search.json"` |
| 按刊名/作者精准检索 | `node "<skill-dir>/scripts/cnki.mjs" search --space-id <ID> --keep-space --journal "法学研究" --q "人工智能" --limit 10` |
| 提取详情并生成去 DOI 引文 | `node "<skill-dir>/scripts/cnki.mjs" detail --space-id <ID> --keep-space --urls-file "<绝对路径>/search.json" --out "<绝对路径>/detail.json"` |
| 离线批量导出 RIS/BibTeX/引文清单 | `node "<skill-dir>/scripts/cnki.mjs" cite --in "<绝对路径>/detail.json" --ris "<绝对路径>/refs.ris" --bib "<绝对路径>/refs.bib" --md "<绝对路径>/refs.md"` |
| 查询目标期刊影响因子与最新目录 | `node "<skill-dir>/scripts/cnki.mjs" journal --space-id <ID> --keep-space --name "法学研究" --limit 15` |
| 下载官方 PDF（自动验 `%PDF-`） | `node "<skill-dir>/scripts/cnki.mjs" download --space-id <ID> --keep-space --url "<论文URL>" --format pdf --out-dir "<绝对路径>/pdfs"` |
| 释放浏览器任务空间 | `node "<skill-dir>/scripts/cnki.mjs" close --space-id <ID>` |

## Zotero 联动策略

- **已配置 `zotero` MCP 时**：调用任何 `zotero_*` 工具前，先运行 `node "<skill-dir>/scripts/cnki.mjs" ensure-zotero`（未运行时自动后台启动 Zotero 并等待本地 API 就绪）；随后直接读取 `detail` 返回的 `cslJson` 字段，调用 `zotero_add_item(source=JSON.stringify(item.cslJson), source_type="csl_json", tags=item.keywords, attach_mode="none")` 入库，并用 `zotero_attach_file(item_key, file_path="<abs>", link_mode="import")` 挂载已下载 PDF（亦可用 `source_type="bibtex"` 批量导入 `refs.bib`）。
- **未配置 `zotero` MCP 时**：运行 `cite --in detail.json --ris refs.ris` 导出标准 `.ris` 文件，用户双击即可导入 Zotero / EndNote / NoteExpress。

## 深入参考文档

- **前置依赖 `ego lite` 安装与排障（macOS / Windows）**：[references/setup-ego-lite.md](./references/setup-ego-lite.md)
- **CNKI 高级检索字段、核心来源代码、CLSCI 22 刊名录与 DOM 细节**：[references/cnki-dom-and-filters.md](./references/cnki-dom-and-filters.md)

## 常见误区与避坑

- **总库 Tab 看不到 CSSCI 复选框**：知网 `kns8s/AdvSearch` 必须先切到“学术期刊”分类才会呈现 `CSSCI`/`北大核心`/`AMI` 复选框；`search` 默认 `--type journal` 已自动切换。
- **不要把机构登录误判为未登录**：高校校园网/CARSI 访问时，顶部常同时显示高校名与“个人登录”按钮；只要识别出高校/机构名即拥有机构检索权限。
- **注意仅 CAJ 文献与无权限拦截**：部分老文献或硕博论文无 `#pdfDown` 按钮，仅提供 CAJ；下载后若返回“文件头非 `%PDF-`”说明当前账号/机构无下载权限或触发验证，切勿保留损坏文件。
- **控制频次防滑块**：知网反爬较严，批量 `detail`（默认 2.2s）和 `download`（默认 3.0s）请保持节流，切勿并发狂刷。
