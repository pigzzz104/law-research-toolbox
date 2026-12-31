# CNKI 文献检索与参考文献生成规范（基于 `cnki-search`）

本规范用于指导 **CNKI 检索 Agent** 与 **发表策略 Agent** 调用同工具箱内的 `cnki-search` 技能（基于 `ego lite`，跨平台零硬编码）完成法学学术文献检索、筛选、引文生成、Zotero 联动、期刊分析与 PDF 下载。

---

## 一、统一工具调用矩阵

所有操作均通过 `cnki-search` 的单一脚本 `scripts/cnki.mjs` 执行（将 `<cnki-dir>` 替换为 `cnki-search` 技能实际目录）：

| 任务场景 | 推荐命令 | 输出 |
| :--- | :--- | :--- |
| 环境与 `zotero-mcp` 检查 | `node "<cnki-dir>/scripts/cnki.mjs" doctor` | Node、`ego-browser` 与 `zotero-mcp` 状态 |
| 登录/机构态核验 | `node "<cnki-dir>/scripts/cnki.mjs" login-check --keep-space` | 高校机构名或个人账号，未登录自动移交手动登录 |
| 核心法学文献检索 | `node "<cnki-dir>/scripts/cnki.mjs" search --space-id <ID> --keep-space --type journal --q "<词>" --field TKA --source CSSCI --clsci --year-from 2021 --sort cite-desc --limit 15 --out "<abs>/search.json"` | 带 `isClsci` 标记的结构化文献列表 |
| 提取详情与去 DOI 引文 | `node "<cnki-dir>/scripts/cnki.mjs" detail --space-id <ID> --keep-space --urls-file "<abs>/search.json" --out "<abs>/detail.json"` | 摘要、关键词、单位、基金、`citationGbt`、`citationLaw`、`cslJson` |
| 离线导出书目与核验清单 | `node "<cnki-dir>/scripts/cnki.mjs" cite --in "<abs>/detail.json" --ris "<abs>/refs.ris" --bib "<abs>/refs.bib" --md "<abs>/refs.md"` | 标准 `.ris` / `.bib` + GB/T 7714（去 DOI）+ 法学脚注清单 |
| 目标期刊影响因子与目录 | `node "<cnki-dir>/scripts/cnki.mjs" journal --space-id <ID> --keep-space --name "法学研究" --limit 15` | 复合/综合影响因子、收录等级、最新栏目与文章目录 |
| 下载官方 PDF（自动验头） | `node "<cnki-dir>/scripts/cnki.mjs" download --space-id <ID> --keep-space --url "<URL>" --format pdf --out-dir "<abs>/pdfs"` | 校验 `%PDF-` 文件头后的有效 PDF 文件 |
| 关闭任务空间 | `node "<cnki-dir>/scripts/cnki.mjs" close --space-id <ID>` | 释放浏览器会话 |

---

## 二、法学文献检索与筛选策略

### 2.1 字段与来源优先级
1. **字段优先级**：`TKA`（篇关摘，综述首选）→ `SU`（主题）→ `TI`（篇名，精确降噪）→ `KY`（关键词）。按刊名追踪用 `--journal "<刊名>"`，按权威学者追踪用 `--author "<姓名>"`。
2. **来源层级，从高到低**：
   - **CLSCI 法学核心期刊参考名录**，见 `cnki-search/references/cnki-dom-and-filters.md`；`--clsci` 与 `--source CSSCI` 独立生效，且仅过滤当前页，判断研究饱和度应看 `databaseTotal` 与多页扫描结果，不得仅以单页命中数决定放宽条件。
   - **CSSCI / 北大核心 / AMI**，传 `--source CSSCI,HX`。
   - 仅当多页核实库内总量确实偏少时，才放宽至全部期刊并在综述中明示来源层级。
3. **时间范围**：制度创新近 5 年（`--year-from`）、司法实践近 3 年、经典理论不限年份并按 `--sort cite-desc` 抓奠基文献。

### 2.2 质量复核与排除标准
- **优先保留**：CLSCI 专业刊（特别是《中国社会科学》《中国法学》《法学研究》三大刊与五院四系学报）、高被引、国家社科基金/教育部项目成果。
- **排除**：无作者匿名短讯、书评、会议综述、增刊/专刊/更正声明。

---

## 三、引用规范与 DOI 清除

`cnki.mjs detail` 与 `cite` 自动生成两套主流法学引文格式，强制剥离所有 `DOI:`、`DOI：` 与 `doi.org` 链接，并支持通过 `--gbt-version 2015|2025` 与 `--law-style clsci|faxuejia` 适配不同高校和目标刊体例。法学脚注中的具体引文页码默认输出 `[待核引文页]` 占位，须对照原文定位后再填入真实页码：

1. **GB/T 7714 格式**：
   > `[1] 车浩. 刑事立法的法教义学反思——基于《刑法修正案(九)》的分析[J]. 法学, 2015, (10): 3-16.`
2. **法学脚注格式**：
   > `车浩：《刑事立法的法教义学反思——基于《刑法修正案(九)》的分析》，《法学》2015年第10期，第[待核引文页]页。`

---

## 四、Zotero 双轨联动规范

1. **轨道一：已配置 `zotero-mcp-server` MCP**
   - **分级前置检查**：本地只读仅需运行 `node "<cnki-dir>/scripts/cnki.mjs" ensure-zotero` 确认 `readReady: true`；执行任何本地写入前，必须先执行 `ensure-zotero`，再调用 `zotero_write_capabilities` 核实本地写入模式。需使用 Zotero 10+ 且非未经授权的 `hybrid` 或云端模式，若已触发 60 秒负缓存则等待满 60 秒或重连 MCP 再复查。
   - **查重与完整性门控**：先按 `item.dedupeQuery` 调用 `zotero_search_items` 并回读比对，确认已有条目时直接复用 `item_key`；缺少作者或关键书目字段的条目不得直接入库。
   - **写入与验真挂载**：调用 `zotero_add_item(source=JSON.stringify(item.cslJson), source_type="csl_json", tags=item.keywords, attach_mode="none")` 写入；下载的 PDF 或 CAJ 必须通过脚本验真，即 `ok: true` 且 `formatVerified: true`，先用 `zotero_get_item_children` 检查未重复挂载后，再调用 `zotero_attach_file(item_key, file_path="<abs>", link_mode="import")`。涉及未公开材料时须先确认桌面端关闭文件云同步。
   - 安装与配置指引见 [setup-zotero-mcp.md](./setup-zotero-mcp.md)。
2. **轨道二：通用零依赖离线兜底**
   - 调用 `cnki.mjs cite --in detail.json --ris refs.ris --bib refs.bib`，生成标准 `.ris` 与 `.bib` 文件供本地导入。

---

## 五、发表策略模式的期刊分析工作流

当用户进入 **模式 10（发表策略）** 时：
1. 根据主题与 `references/journals_cssci_law.md` 圈定 3–5 本候选目标刊；
2. 对每本候选刊运行 `cnki.mjs journal --name "<刊名>" --limit 15`，获取**真实复合/综合影响因子、最新栏目设置（如“理论前沿”“数智法治”“部门法域”）与近期刊文方向**；
3. 可叠加 `cnki.mjs search --journal "<刊名>" --q "<主题词>" --year-from 2023` 查该刊近 3 年是否已有同题发文（评估撞题风险与话题契合度）。

---

## 六、风控与人机协作规范

- 同一检索任务的 `search` → `detail` → `download` 必须在同一个 `--space-id` 内连续完成（确保知网 `v=` 签名有效）。
- 返回 `actionRequired: "USER_MANUAL_LOGIN"` 或 `"USER_SOLVE_CAPTCHA"` 时立即停止自动化，提示用户在浏览器中完成登录或滑块拼图后，调用 `wait-login --space-id <ID>` 恢复执行。
- 下载 PDF 失败（如“仅提供 CAJ”或“文件头非 `%PDF-`”）时如实告知用户，严禁伪造全文内容。
