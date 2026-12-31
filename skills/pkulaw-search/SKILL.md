---
name: pkulaw-search
description: Use when searching Chinese judicial cases or statutes on PKULaw (北大法宝, pkulaw.com) with anti-rate-limit pacing and automatic fallback to Yuandian (元典智库 MCP, open.chineselaw.com/mcp), verifying statute validity, filtering precedents by court level, reference tier, procedure, cause of action, or year, running advanced multi-field or section-scoped legal queries, checking legal citation hallucinations via Yuandian, or downloading official Word/PDF/TXT case documents.
---

# 北大法宝 V6 与元典智库 MCP 检索技能

**前置运行时依赖**：
- **主源（北大法宝 V6）**：Node.js ≥ 18 与已安装并完成首次 Onboarding 的 **ego lite**（支持 **macOS 与 Windows**；无需额外安装 `ego-browser` Skill）。
- **回退源（元典智库 MCP，强烈推荐选配）**：仅需 Node.js ≥ 18 与用户自备的元典开放平台 API Token（零浏览器依赖，macOS / Windows / Linux 通用；首次配置见 [references/setup-yuandian-mcp.md](./references/setup-yuandian-mcp.md)）。

## 概述

采用 **「北大法宝 V6 主检索（`scripts/pkulaw.mjs`）＋ 元典智库 MCP 回退（`scripts/yuandian.mjs` 或原生 `yuandian` MCP）」** 双源架构：
- 主源 `pkulaw.mjs` 内置**跨进程单并发互斥锁、持久化节流账本、风控冷却保护、拟人逐字输入与阅读滚动**，覆盖司法案例 16 维筛选、法律法规 7 维筛选及官方 Word/WPS/PDF/TXT 下载；
- 回退源 `yuandian.mjs` 在法宝限流、滑块受阻、无账号、未装 `ego lite` 或需自然语言语义检索/单条法条定位时自动接管，并输出统一格式的 `courtView`、`holding` 与 `zoteroPayload`。

## 核心红线（防限流风控、回退切换与安全边界）

1. **先检环境**：首次使用或报错时先运行 `pkulaw.mjs doctor`（同步汇报 `ego-browser`、冷却期状态与 `yuandianFallback` 配置状态）。若未装 `ego lite` 且已配元典 Token，可直接走元典回退；若均未就绪，按 [references/setup-ego-lite.md](./references/setup-ego-lite.md) 或 [references/setup-yuandian-mcp.md](./references/setup-yuandian-mcp.md) 引导配置。
2. **严格防限流风控纪律（避免账号/IP 频控）**：
   - **严禁并发刷法宝**：绝不可派发多个并行子智能体同时调用 `pkulaw.mjs`（脚本已内置跨进程互斥锁强制串行，且跨命令间自动插入 3.5–6.5s 随机间隔，高频自动升档至 6.5–10.5s）。
   - **先精筛再抓全文**：先用 `advanced --section "法院认为"` + 法院/年份筛选把候选列表收窄至最相关 5–8 篇，再调用 `detail`（默认 4s ±30% 随机抖动，每 5 篇自动长停顿 6–10s）；单次 `detail` 建议 **≤ 8 篇**，`download` 建议 **≤ 5 篇**，切勿传 `--no-throttle` 连刷。
   - **触发限流立即止损并回退**：一旦返回 `rateLimited: true` 或 `actionRequired: "FALLBACK_TO_YUANDIAN"`，脚本会自动写入 10 分钟风控冷却期。**严禁加 `--ignore-cooldown` 硬重试撞墙**，应立即切换元典智库继续检索。
3. **自动回退元典智库路由**：
   - **何时回退**：法宝触发限流/冷却期、连续弹窗人机验证、用户无北大法宝账号、未安装 `ego lite`（或 Linux 环境），或用户明确需要自然语言语义找类案/按条号查法条历史版本。
   - **如何回退**：若当前 Agent 已挂载原生 `yuandian` MCP 服务器，可直接调用对应 `yuandian_*` MCP 工具；否则调用内置 `node "<skill-dir>/scripts/yuandian.mjs"`。若返回 `actionRequired: "CONFIGURE_YUANDIAN_TOKEN"`，暂停并按 [references/setup-yuandian-mcp.md](./references/setup-yuandian-mcp.md) 指导用户首次配置自己的 API Token（**本技能绝不内置或索取明文秘钥进代码**）。
4. **手动登录与验证码零绕过**：法宝返回 `USER_MANUAL_LOGIN` 或 `USER_SOLVE_CAPTCHA` 时立即暂停并交由用户在浏览器中手动完成，严禁代填密码或绕过滑块；如用户不愿反复过滑块，可直接改走元典回退。
5. **强制收尾清理**：多步法宝操作复用 `--keep-space` + `--space-id <ID>`（减少新建窗口与重复登录态检测请求），结束后务必 `close --space-id <ID>`。
6. **先核验再引用**：无论主源还是回退源，列表摘要均不可直接作为裁判依据，必须经 `detail` / `case-detail` / `law-detail` 核验完整正文。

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
| 确认解封后手动清除冷却期 | `node "<skill-dir>/scripts/pkulaw.mjs" clear-cooldown` |
| **【元典回退】**检查 Token 与积分 | `node "<skill-dir>/scripts/yuandian.mjs" doctor` |
| **【元典回退】**权威/普通/语义类案检索 | 权威：`search-case --mode authoritative --q "关键词" --sources 指导性案例`；普通：`search-case --mode judicial --reasoning "本院认为关键词"`；语义：`search-case --mode semantic --q "自然语言问题" --court-level 最高` |
| **【元典回退】**案例详情与原文 `.txt` 导出 | `node "<skill-dir>/scripts/yuandian.mjs" case-detail --from-file "<绝对路径>/yd_cases.json" --save-dir "<绝对路径目录>"` |
| **【元典回退】**法规/法条检索与详情 | 法规：`search-law --mode regulation --name "民法典"`；法条：`search-law --mode article --name "民法典" --q "违约金"`；语义：`search-law --mode semantic --q "违约金过高如何调整"`；详情：`law-detail --name "中华人民共和国民法典" --article "585"` |
| **【元典回退】**法律引用幻觉校验 | `node "<skill-dir>/scripts/yuandian.mjs" hall-detect --in "<绝对路径>/草稿.md"`，默认仅抽提结构化引用标识外发，原文外发须显式传 `--allow-raw-text --confirm-external-send` |

## 典型端到端工作流

```text
# 1. 环境与登录检查（若返回 INSTALL_EGO_LITE 或 USER_MANUAL_LOGIN，暂停引导用户处理）
node "<skill-dir>/scripts/pkulaw.mjs" doctor
node "<skill-dir>/scripts/pkulaw.mjs" login-check --keep-space
# 假设返回 spaceId = 16

# 2. 高级检索：限定“法院认为”段落避免起诉状噪音，再按法院级别过滤并排序
node "<skill-dir>/scripts/pkulaw.mjs" advanced --space-id 16 --keep-space --fulltext "合同解除 可得利益" --fulltext2 "减损义务" --section "法院认为" --filter "法院级别=高级人民法院" --sort date-desc --limit 10 --out "<绝对路径>/search_res.json"

# 3. 抓取候选案例完整正文与裁判主文，保存结构化核验档，默认 4s ±30% 节流防风控
node "<skill-dir>/scripts/pkulaw.mjs" detail --space-id 16 --keep-space --urls-file "<绝对路径>/search_res.json" --out "<绝对路径>/verified_cases.json"

# 4. 下载最终入选案例或法律法规的官方 Word / PDF / TXT（默认保留字段信息、去除法宝联想）
node "<skill-dir>/scripts/pkulaw.mjs" download --space-id 16 --keep-space --url "https://www.pkulaw.com/pfnl/xxxx.html" --format pdf --keep-fields true --keep-related false --out-dir "<绝对路径>/attachments"

# 5. 释放任务空间
node "<skill-dir>/scripts/pkulaw.mjs" close --space-id 16
```

## Zotero 联动

- `detail` 与元典详情返回的每条案例或法规自带 `zoteroPayload`，含 `cslJson`、`updateFields`、`conditionalDateFields`、`dedupeKey`、`dedupeQuery`、`tags` 与 `offlineRis`。
- 本地写入前先运行 `node "<skill-dir>/scripts/pkulaw.mjs" ensure-zotero` 确认 `readReady: true`，再调用 `zotero_write_capabilities` 核实本地写入模式，严禁未经授权切入 `hybrid` 或云端模式。
- 写前先按 `dedupeQuery` 查重并回读核对身份；新建条目后先调用 `zotero_get_item_metadata(item_key)` 回读，仅补写缺失的 `updateFields`，且仅当原生日期为空时补写 `conditionalDateFields`，补写后再次回读确认日期无重复拼接，再挂载已验真原件。写入受阻时使用 `offlineRis` 或 `cslJson` 离线归档。
- 调用原生 `yuandian_hall_detect` 前，严禁直接传入未脱敏论文草稿、当事人信息或涉密内容；须先完成结构化引文抽提与脱敏，向用户说明目标主机并取得明确授权。

## 深入参考文档

- **前置依赖 `ego lite` 安装与排障指南（macOS / Windows）**：阅读 [references/setup-ego-lite.md](./references/setup-ego-lite.md)
- **元典智库 MCP 回退首次配置 Token 与工具映射指南**：阅读 [references/setup-yuandian-mcp.md](./references/setup-yuandian-mcp.md)
- **页面字段、16 维案例/7 维法规筛选对照表、排序与下载细节**：阅读 [references/pkulaw-dom-and-filters.md](./references/pkulaw-dom-and-filters.md)
- **类案检索策略、参照级别位阶与核验底线**：阅读 [references/legal-research-rigor.md](./references/legal-research-rigor.md)

## 常见误区与避坑

- **高频连刷触发北大法宝风控**：北大法宝对短时间高频检索/翻页/连抓详情极其敏感。**切勿并发启动多个法宝检索子智能体**；每轮先用精确条件过滤再抓 5–8 篇详情；一旦遇到限流直接切 `yuandian.mjs`（或原生 `yuandian` MCP）完成剩余任务，切忌反复重试延长封禁。
- **Windows 路径与编码**：所有文件路径均应传给脚本自动解析；脚本已内置纯 ASCII 管道传输（免疫 CP936/CP437 中文乱码）、CVE-2024-27980 安全的 `.exe`/`.cmd` 调用区分，以及 Windows 禁用字符/保留设备名/260 字符 `MAX_PATH` 自动截断保护。
- **误将预加载滑块当验证码**：北大法宝高级检索页常驻隐藏的腾讯滑块 `iframe`（`y=-1000000, opacity=0`），脚本已做可见性过滤，切勿手写粗糙 DOM 检测误判。
- **限定段落与词距互斥**：高级检索中 `--section` 选非“不限”（如 `法院认为`）时，界面不提供“同段/同句”词距控件；需词距组合时保持 `--section 不限` 并用 `--proximity 同段|同句|间隔 --distance 30`。
- **误把编者评析当判词原文**：`detail` 输出的 `hasEditorial: true` 表示页面含评析/裁判要旨/编者按，引用时务必严格区分编者评析与法院裁判正文。
- **漏读完整说理**：切勿用 `lastIndexOf("本院认为")` 截取，容易跳过主说理段；使用 `detail` / `case-detail` 输出的 `courtView`、`holding` 并核对完整 `fullText`。
