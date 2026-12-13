---
name: pkulaw-search
description: Use when searching Chinese judicial cases or statutes on PKULaw (北大法宝, pkulaw.com), filtering precedents by court level, reference tier, procedure, cause of action, or year, running advanced multi-field or section-scoped legal queries, or downloading official Word/PDF/TXT case documents via browser automation.
---

# 北大法宝 V6 浏览器自动化检索技能

**前置运行时依赖**：Node.js ≥ 18 与已安装并完成首次 Onboarding 的 **ego lite**（提供 `ego-browser` CLI；仅需本机安装 `ego lite`，无需额外安装 `ego-browser` Skill）。支持 **macOS 与 Windows**。

## 概述

通过统一跨平台脚本 `scripts/pkulaw.mjs` 驱动 `ego-browser` 操作北大法宝 V6（`pkulaw.com`），支持环境自检、手动登录移交、司法案例/法律法规普通检索与高级检索、多维左侧聚类筛选、文书全文结构化提取及官方 Word/WPS/PDF/TXT 文档下载。

## 核心红线（环境、登录与安全边界）

1. **先检环境**：首次使用或报错时先运行 `doctor`。若返回 `actionRequired: "INSTALL_EGO_LITE"` / `"UPGRADE_EGO_LITE"` / `"UNSUPPORTED_PLATFORM"`，停止自动化并按 [references/setup-ego-lite.md](./references/setup-ego-lite.md) 引导用户安装或升级 `ego lite`。
2. **手动登录原则**：执行检索前先运行 `login-check --keep-space`。当返回 `actionRequired: "USER_MANUAL_LOGIN"` 时，脚本会自动打开登录页并调用 `task.handOff()` 移交控制权；**立即停止自动化并告知用户在浏览器中手动完成登录**（支持账号密码、微信扫码或 CARSI 高校机构认证）。严禁索要密码或代填凭据。
3. **验证码零绕过**：当任意命令返回 `actionRequired: "USER_SOLVE_CAPTCHA"` 时，立即暂停并请用户在浏览器窗口中手动完成验证，完成后复用原 `--space-id` 继续。
4. **强制收尾清理**：多步操作使用 `--keep-space` 与 `--space-id <ID>` 复用同一任务空间，全部结束后必须执行 `close --space-id <ID>`。
5. **先核验再引用**：列表摘要不可作为裁判依据。凡写入正式法律意见、代理词或检索报告的案例，必须经 `detail` 或 `download` 核验完整“本院认为”与“裁判结果”。

## 快速命令参考

将 `<skill-dir>` 替换为本技能 `SKILL.md` 所在的实际目录路径，通过 `node` 调用（macOS bash/zsh 与 Windows PowerShell/cmd 均通用；运行 `--help` 查看完整参数）：

| 场景 | 命令 |
| :--- | :--- |
| 检查运行环境与 `ego-browser` | `node "<skill-dir>/scripts/pkulaw.mjs" doctor` |
| 检查并自动后台启动 Zotero | `node "<skill-dir>/scripts/pkulaw.mjs" ensure-zotero` |
| 检查登录态（并保持会话） | `node "<skill-dir>/scripts/pkulaw.mjs" login-check --keep-space` |
| 用户手动登录后复核 | `node "<skill-dir>/scripts/pkulaw.mjs" wait-login --space-id <ID>` |
| 司法案例普通检索 + 多维筛选 | `node "<skill-dir>/scripts/pkulaw.mjs" search --space-id <ID> --keep-space --q "关键词" --filter "法院级别=最高人民法院" --filter "审理程序=再审" --limit 10` |
| 司法案例高级检索（段落限定+筛选+排序） | `node "<skill-dir>/scripts/pkulaw.mjs" advanced --space-id <ID> --keep-space --fulltext "背靠背 付款条件" --fulltext2 "中小企业" --section "法院认为" --filter "法院级别=高级人民法院" --sort relevance --limit 10` |
| 法律法规检索与筛选 | `node "<skill-dir>/scripts/pkulaw.mjs" search --space-id <ID> --keep-space --db law --q "中小企业 大型企业 批复" --filter "效力位阶=司法解释" --filter "时效性=现行有效"` |
| 提取全文与“本院认为/裁判结果” | `node "<skill-dir>/scripts/pkulaw.mjs" detail --space-id <ID> --keep-space --url "<文书URL>" --out "<绝对路径>/cases.json"` |
| 下载官方 Word / PDF / TXT | `node "<skill-dir>/scripts/pkulaw.mjs" download --space-id <ID> --keep-space --url "<文书URL>" --format word --out-dir "<绝对路径目录>"` |
| 关闭并清理浏览器空间 | `node "<skill-dir>/scripts/pkulaw.mjs" close --space-id <ID>` |

## 典型端到端工作流

```text
# 1. 环境与登录检查（若返回 INSTALL_EGO_LITE 或 USER_MANUAL_LOGIN，暂停引导用户处理）
node "<skill-dir>/scripts/pkulaw.mjs" doctor
node "<skill-dir>/scripts/pkulaw.mjs" login-check --keep-space
# 假设返回 spaceId = 16

# 2. 高级检索：限定“法院认为”段落避免起诉状噪音，再按法院级别过滤并排序
node "<skill-dir>/scripts/pkulaw.mjs" advanced --space-id 16 --keep-space --fulltext "合同解除 可得利益" --fulltext2 "减损义务" --section "法院认为" --filter "法院级别=高级人民法院" --sort date-desc --limit 10 --out "<绝对路径>/search_res.json"

# 3. 抓取候选案例完整正文与裁判主文，保存结构化核验档（内置 1.8s 节流防验证码）
node "<skill-dir>/scripts/pkulaw.mjs" detail --space-id 16 --keep-space --urls-file "<绝对路径>/search_res.json" --out "<绝对路径>/verified_cases.json"

# 4. 下载最终入选案例或法律法规的官方 Word / PDF / TXT（默认保留字段信息、去除法宝联想）
node "<skill-dir>/scripts/pkulaw.mjs" download --space-id 16 --keep-space --url "https://www.pkulaw.com/pfnl/xxxx.html" --format pdf --keep-fields true --keep-related false --out-dir "<绝对路径>/attachments"

# 5. 释放任务空间
node "<skill-dir>/scripts/pkulaw.mjs" close --space-id 16
```

## Zotero 联动（已配置 `zotero` MCP 时可选）

- `detail` 返回的每条案例或法规自带 `zoteroPayload`（含 `cslJson`、`updateFields`、`tags`）：调用任何 `zotero_*` MCP 工具前先运行 `node "<skill-dir>/scripts/pkulaw.mjs" ensure-zotero`（未运行时自动后台启动并等待本地 API 就绪）；随后先调用 `zotero_add_item(source=JSON.stringify(doc.zoteroPayload.cslJson), source_type="csl_json", tags=doc.zoteroPayload.tags, attach_mode="none")` 创建 `case`/`statute` 条目，再调用 `zotero_update_item(item_key, fields=doc.zoteroPayload.updateFields)` 补齐原生法律字段（`caseName`/`court`/`dateDecided` 或 `nameOfAct`/`dateEnacted`），最后用 `zotero_attach_file` 挂载下载好的官方 `.doc`/`.pdf`/`.txt` 原件。

## 深入参考文档

- **前置依赖 `ego lite` 安装与排障指南（macOS / Windows）**：阅读 [references/setup-ego-lite.md](./references/setup-ego-lite.md)
- **页面字段、16 维案例/7 维法规筛选对照表、排序与下载细节**：阅读 [references/pkulaw-dom-and-filters.md](./references/pkulaw-dom-and-filters.md)
- **类案检索策略、参照级别位阶与核验防反杀纪律**：阅读 [references/legal-research-rigor.md](./references/legal-research-rigor.md)

## 常见误区与避坑

- **Windows 路径与编码**：所有文件路径均应传给脚本自动解析；脚本已内置纯 ASCII 管道传输（免疫 CP936/CP437 中文乱码）、CVE-2024-27980 安全的 `.exe`/`.cmd` 调用区分，以及 Windows 禁用字符/保留设备名/260 字符 `MAX_PATH` 自动截断保护。
- **误将预加载滑块当验证码**：北大法宝高级检索页常驻隐藏的腾讯滑块 `iframe`（`y=-1000000, opacity=0`），脚本已做可见性过滤，切勿手写粗糙 DOM 检测误判。
- **限定段落与词距互斥**：高级检索中 `--section` 选非“不限”（如 `法院认为`）时，界面不提供“同段/同句”词距控件；需词距组合时保持 `--section 不限` 并用 `--proximity 同段|同句|间隔 --distance 30`。
- **误把编者评析当判词原文**：`detail` 输出的 `hasEditorial: true` 表示页面含评析/裁判要旨/编者按，引用时务必严格区分编者评析与法院裁判正文。
- **漏读完整说理**：切勿用 `lastIndexOf("本院认为")` 截取，容易跳过主说理段；使用 `detail` 输出的 `courtView`、`holding` 并核对完整 `fullText`。
- **高频连刷触发风控**：批量抓取或下载保持默认节流间隔（`detail` ≥ 1800ms、`download` ≥ 2500ms），复杂多轮类案检索建议交由子智能体执行。
