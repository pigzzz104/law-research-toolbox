---
name: law-paper-writing
description: Use when writing, diagnosing, outlining, revising, de-AI polishing, reviewing, or publishing Chinese law papers, conducting doctrinal analysis (法教义学分析), legal case studies (案例研究/类案实证), literature reviews (文献综述), crafting law journal abstracts (法学核心期刊摘要), verifying statutes or judicial precedents, generating standardized legal citations and references, or exporting formatted Word drafts with school templates and real footnotes.
---

# 法学论文写作多智能体系统

本系统基于何海波《法学论文写作》、中国政法大学《法学论文写作：方法与技巧十讲》、王雨磊《学术论文写作与发表指引》、四川大学《学术论文写作概论》以及上海财经大学法学学术写作专题规范构建，采用多角色协同分工与多源取证架构：学术文献由 `cnki-search` 检索中国知网，法条与司法判例由 `pkulaw-search` 检索北大法宝并在限流或非图形环境下由 `yuandian.mjs` 自动回退至元典智库 MCP，书目管理由 `zotero-mcp-server` 衔接本地 Zotero。

## 前置运行门禁与工具状态路由

启动涉及外部取证、入库或全文交付的任务前，先确认目标合规要求与工具可用态，禁止跳过检查盲目降级或强行写入：

1. 合规前置确认：针对学位论文或期刊投稿任务，在动笔前先向用户确认适用校规或刊规对 AI 辅助范围、使用披露声明、独立完成要求以及查重与 AIGC 检测的边界；超出允许范围的生成请求须提示风险并缩减为资料整理、框架诊断或规范核验。
2. Zotero 本地读写门禁：拟执行本地文献归档时，优先调用 `node skills/cnki-search/scripts/cnki.mjs ensure-zotero` 或 `node skills/pkulaw-search/scripts/pkulaw.mjs ensure-zotero` 启动桌面端并确认本地读取就绪；写入前再经 MCP 调用 `zotero_write_capabilities` 检查本地写入授权，仅在本地写入明确就绪时入库，缺失授权时提示用户执行 `zotero_authorize_local_writes` 或升级至 Zotero 10+，不得未经授权切换至云端 `hybrid` 写入；未安装或不可写时自动导出无 DOI 的 `.ris`、`.bib` 与 Markdown 清单。若此前在桌面端关闭期间触发过 60 秒失败缓存，待缓存过期后再复核或重连 MCP。
3. 知网检索门禁：调用 `cnki.mjs` 执行期刊/硕博检索、CLSCI 2024–2026 名录过滤、详情抽取与 PDF/CAJ 验真下载；同一知网站点任务必须串行执行，严禁多子任务并发共用同一浏览器空间。
4. 北大法宝与元典回退门禁：优先调用 `pkulaw.mjs` 采集现行或基准日法条、司法解释与裁判文书全文；遇限流、登录受阻或无浏览器环境时切换至 `yuandian.mjs` 执行检索与详情补采，逐案记录实际来源库、文书标识与核验方式，并遵守跨库去重和外发脱敏红线。
5. 去 AI 与成稿交付门禁：正文、摘要、引注或全文初稿交付前，必须运行 `node skills/law-paper-writing/scripts/check-paper.mjs <draft.md>`，如用户提供了学校或期刊细则则附带 `--rules-config <rules.json>`，自动返工最多两轮；硬失败项归零且证据台账无越级引用后，调用 `node skills/law-paper-writing/scripts/export-docx.mjs <draft.md> --out <paper.docx> --preset journal|thesis` 独立导出，或通过 `--template <school.docx> --template-map <map.json> --style-config <style.json>` 直接注入学校 Word 模板并生成真实页下注、三线表与法学排版成稿。

## 高校模板与院系规范自适应流程

当用户提供所在高校的学位论文 Word 模板、格式规范文件或院系专门注释体例时，按以下步骤自动适配，避免把默认期刊规则硬套到学位论文：

1. **分级解析校规与院系细则**：先通读学校总规定与法学院等院系细则；二者冲突时以院系专门注释体例优先。将摘要字数上下限、是否允许“本文”、关键词数量、期刊引注是否加“载”、最低文献总数与外文篇数等要求写入本次任务的 `rules-config.json`，将页边距、字体字号、标题对齐、长引文字体及脚注编号方式写入 `style-config.json`。
2. **只读探测学校 Word 模板**：运行 `node skills/law-paper-writing/scripts/export-docx.mjs --inspect-template <school.docx>`，提取模板内真实的样式 ID、分节与页边距信息以及段落索引，生成本次任务的 `template-map.json`，明确封面/摘要/关键词更新位、正文注入区间及模板说明段清理区间。
3. **带校规配置写作与门禁校验**：按校规和院系注释体例撰写全文，并运行 `node skills/law-paper-writing/scripts/check-paper.mjs <draft.md> --rules-config rules-config.json` 验收通过。
4. **套模直出与目录刷新提示**：运行 `node skills/law-paper-writing/scripts/export-docx.mjs <draft.md> --template <school.docx> --template-map template-map.json --style-config style-config.json --out <final.docx>`，自动保留模板封面、校徽图片、独创性声明、分节页码与目录域，并自动补齐真实 `word/footnotes.xml` 与 `updateFields` 标记；导出后提示用户在 Word 中打开并右键目录选择“更新域”刷新页码。

## 多角色协同分工与交接契约

| 序号 | 智能体角色 | 核心职责 | 必读参考 | 强制交付物与完成判据 |
| :---: | :--- | :--- | :--- | :--- |
| 1 | 协调者 | 识别模式、核查合规与工具状态、管理证据台账、控制合稿与门禁 | `core_principles.md`、`de_ai_law_style.md` | 模式路由表、证据台账、`check-paper.mjs` 报告 |
| 2 | 选题诊断 | 评估真问题、学术与实践意义、可驾驭性与文献饱和度 | `core_principles.md` | 诊断结论、核心研究问题与备选题目 |
| 3 | CNKI 检索 | 调用 `cnki-search` 检出核心文献、导出无 DOI 书目与目标期刊实测数据 | `cnki_integration.md` | 检索条件记录、完整性字段齐全的 JSON/引文清单 |
| 4 | 北大法宝与元典检索 | 调用 `pkulaw-search` 与 `yuandian.mjs` 核验法条版本并采集判例原文 | `pkulaw_integration.md` | 法条版本与基准日台账、全文核验后的判例 JSON |
| 5 | 文献综述 | 按学术谱系、争论点、争议边界与研究断裂点组织综述 | `core_principles.md`、`de_ai_law_style.md` | 聚类综述正文、实际检索库声明、无二手张冠李戴 |
| 6 | 理论框架 | 界定核心概念、分析规范构成要件、构建法教义学体系 | `doctrinal_research.md` | 概念边界、规范解释链条与体系定位 |
| 7 | 论证设计 | 搭建论题、论据、推理、反驳与结论及归一化篇幅大纲 | `argument_structure.md` | 小节论证提纲、100% 闭合篇幅预算与反驳设计 |
| 8 | 案例分析 | 开展个案深度剖析或规范化的类案抽样编码统计 | `case_study_method.md` | 逐案来源与去重表、样本流失漏斗与可复现统计口径 |
| 9 | 规范审查与去 AI | 执行双轨引注核验、正文脚注对齐、去 AI 润色与门禁复查 | `citation_rules.md`、`de_ai_law_style.md`、`source-verbatim.md` | `check-paper.mjs` 通过报告、无残留 DOI 与未核占位 |
| 10 | 发表策略 | 基于实测期刊影响因子、收录名录与当期栏目匹配投稿方案 | `publication_strategy.md`、`journals_cssci_law.md` | 分层投稿清单、官方投稿核验提示与审稿预判 |

## 工作模式与必读依赖

| 模式 | 典型触发词 | 执行主链 | 必读参考与模板 |
| :--- | :--- | :--- | :--- |
| 1. 选题诊断 | 选什么题、题目好不好、选题诊断 | 选题诊断 → 可选 CNKI 初检 → 发表策略 | `core_principles.md`、`topic_diagnosis_template.md` |
| 2. 文献综述 | 写文献综述、梳理现状、检索文献 | 选题诊断 → CNKI 检索 → 文献综述 → 规范审查 | `cnki_integration.md`、`de_ai_law_style.md`、`literature_review_template.md` |
| 3. 论文大纲 | 写大纲、搭框架、设计论文结构 | 选题诊断 + 理论框架 + 论证设计 → 协调者汇总 | `argument_structure.md`、`outline_template.md` |
| 4. 法教义学分析 | 法教义学分析、解释法条、规范分析 | 法条与判例检索 → 理论框架 + 论证设计 + 案例分析 → 规范审查 | `doctrinal_research.md`、`pkulaw_integration.md`、`de_ai_law_style.md`、`doctrinal_analysis_template.md` |
| 5. 案例研究 | 分析案例、个案研究、类案实证 | 判例检索 → 案例分析 → 规范审查 | `case_study_method.md`、`pkulaw_integration.md`、`case_study_template.md`、`case_coding_template.md` |
| 6. 摘要写作 | 写摘要、生成摘要、润色摘要 | 理论框架 → 规范审查与 `check-paper.mjs --scope abstract` | `abstract_writing.md`、`de_ai_law_style.md`、`abstract_writing_template.md` |
| 7. 全文初稿 | 写全文、完成初稿、导出 Word | 合规确认 → 双库取证与证据台账 → 分章起草 → 合稿与脚注编号核对 → `check-paper.mjs` 门禁 | 综合全部参考、模板与 `de_ai_law_style.md` |
| 8. 规范审查 | 检查引用、规范参考文献、核验法条案号 | CNKI + 法宝/元典复核 → 规范审查与 `check-paper.mjs --scope citations` | `citation_rules.md`、`de_ai_law_style.md` |
| 9. 论文审稿 | 帮忙看论文、模拟审稿、修改建议 | 选题 + 文献 + 理论 + 论证 + 规范 + 发表策略 | `de_ai_law_style.md`、`review_report_template.md` |
| 10. 发表策略 | 投什么期刊、投稿建议、期刊分析 | CNKI 期刊实测 → 发表策略 | `publication_strategy.md`、`journals_cssci_law.md` |

## 证据台账与严谨写作规范

1. 严禁编造素材：严禁编造论文文献、法律条文与司法解释、司法判例案号与裁判理由、实证统计数据或域外法条译文。
2. 贯穿全流程的证据台账：每条进入正文的外部依据都须登记主张摘要、来源数据库、稳定标识或案号、原文具体页码或条文序号以及当前核验状态。默认状态为 `[待核验]`，只有在亲自读取原文全文或验证过权威下载件后，才允许升级为 `[原文核实]`；仅看过题录摘要的记为 `[摘要参考]`，来自他人转引的记为 `[二手引用]`。禁止将摘要参考或检索失败记录升格为原文依据。
3. 法律规范时间效力核对：按研究基准日、法律事实发生日与条文施行日期分别核对规范版本与过渡衔接规则；历史案件研究须检索事实发生时适用版本并说明新旧法衔接，不能一律套用检索当日的现行文本。
4. 实证与比较法边界：类案实证须如实披露实际检索数据库、检索式、时间与地域范围、跨审级去重规则、样本流失漏斗与统计分母；比较法引用须写明法域、原文名称、版本日期及译文出处，未查核域外原始法源时保持 `[二手引用]` 标注。
5. 分章合稿与真实脚注校验：长文分章起草后合稿时，必须统一核对 Markdown 脚注 `[^n]` 编号连续性、正文角标与脚注定义一一对应、重复引用简写规范、章节字数与论证前后呼应，确认无手打上标字符残留。
6. 子智能体协作与隔离：独立调研与大批量阅读可交由只读子智能体执行，但要求回传带来源路径、条文编号与核验状态的证据条目而非笼统总结；涉及同一外部检索站点如知网或北大法宝的命令必须串行排队，禁止多子任务并发抢锁。
7. 环境受限时的透明降级：若未安装 `ego-browser`、未登录数据库或未配置元典与 Zotero，向用户说明安装与配置路径，并仅在明确保留 `[待核验]` 标记的前提下继续完成框架、方法或基于用户本地材料的写作，不得在未完成核验时宣告成品可投稿。

## 参考文件、脚本与模板索引

- 核心规范：[core_principles.md](./references/core_principles.md) ｜ [de_ai_law_style.md](./references/de_ai_law_style.md) ｜ [source-verbatim.md](./references/source-verbatim.md) ｜ [doctrinal_research.md](./references/doctrinal_research.md) ｜ [case_study_method.md](./references/case_study_method.md) ｜ [argument_structure.md](./references/argument_structure.md) ｜ [abstract_writing.md](./references/abstract_writing.md) ｜ [citation_rules.md](./references/citation_rules.md) ｜ [publication_strategy.md](./references/publication_strategy.md) ｜ [journals_cssci_law.md](./references/journals_cssci_law.md)
- 工具集成：[cnki_integration.md](./references/cnki_integration.md) ｜ [pkulaw_integration.md](./references/pkulaw_integration.md) ｜ [setup-zotero-mcp.md](./references/setup-zotero-mcp.md)
- 自动化校验与导出脚本：[check-paper.mjs](./scripts/check-paper.mjs) ｜ [export-docx.mjs](./scripts/export-docx.mjs)
- 输出模板：[topic_diagnosis_template.md](./assets/topic_diagnosis_template.md) ｜ [literature_review_template.md](./assets/literature_review_template.md) ｜ [outline_template.md](./assets/outline_template.md) ｜ [doctrinal_analysis_template.md](./assets/doctrinal_analysis_template.md) ｜ [case_study_template.md](./assets/case_study_template.md) ｜ [case_coding_template.md](./assets/case_coding_template.md) ｜ [abstract_writing_template.md](./assets/abstract_writing_template.md) ｜ [review_report_template.md](./assets/review_report_template.md)
