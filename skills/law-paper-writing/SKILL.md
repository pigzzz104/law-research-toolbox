---
name: law-paper-writing
description: Use when writing, diagnosing, outlining, reviewing, or publishing Chinese law papers, conducting doctrinal analysis (法教义学分析), legal case studies (案例研究/类案实证), literature reviews (文献综述), crafting law journal abstracts (法学核心期刊摘要), verifying statutes or judicial precedents, or generating standardized legal citations and references.
---

# 法学论文写作多智能体系统 (Law Paper Writing)

基于何海波《法学论文写作》、中国政法大学《法学论文写作：方法与技巧十讲》、王雨磊《学术论文写作与发表指引》、四川大学《学术论文写作概论》四部权威教材构建，采用 **10-Agent 双库检索协同架构**：**学术文献走 `cnki-search`（中国知网），法条与司法判例走 `pkulaw-search`（北大法宝）**，形成「学说 + 规范 + 判例」法学研究证据铁三角。

**可选协同子技能**（同插件内置，按需调用，均基于 Node.js ≥ 18 + `ego lite`）：
- **CNKI 检索**：`cnki-search`（学术期刊/硕博检索、CSSCI/CLSCI 22 刊过滤、去 DOI 引文/`.ris`、PDF 下载、期刊影响因子与目录）
- **北大法宝检索**：`pkulaw-search`（司法案例高级检索与 16 维筛选、现行有效法律法规核验、官方 Word/PDF/TXT 下载）
- **Zotero 联动**：推荐选配 `zotero-mcp`（检测到 `zotero` MCP 工具时直接入库与挂附件，否则自动导出标准 `.ris`/`.bib`，配置见 [references/setup-zotero-mcp.md](./references/setup-zotero-mcp.md)）

## 10-Agent 协同分工

| 序号 | 智能体角色 | 核心职责 | 按需参考 |
| :---: | :--- | :--- | :--- |
| 1 | 协调者 (Coordinator) | 识别需求模式、分派子任务、汇总核验、把控证据安全 | `references/core_principles.md` |
| 2 | 选题诊断 (Topic Diagnosis) | 问题意识三原则（真问题/有意义/能驾驭）、创新点与文献饱和度评估 | `references/core_principles.md` |
| 3 | **CNKI 检索 (CNKI Search)** | 调用 `cnki-search` 检索核心期刊、提取元数据、生成去 DOI 引文与 `.ris`/Zotero 入库、分析目标期刊 | `references/cnki_integration.md` |
| 4 | **北大法宝检索 (PKULaw Search)** | 调用 `pkulaw-search` 核验现行有效法条/司法解释、采集指导性/公报/高院类案样本与全文核验 | `references/pkulaw_integration.md` |
| 5 | 文献综述 (Literature Review) | 文献聚类、脉络梳理、共识分歧识别与研究缺口提炼 | `references/core_principles.md` |
| 6 | 理论框架 (Theoretical Framework) | 概念界定与法教义学体系建构 | `references/doctrinal_research.md` |
| 7 | 论证设计 (Argument Design) | 法律论证五要素（论题/论据/论证/反驳/结论）与论文结构设计 | `references/argument_structure.md` |
| 8 | 案例分析 (Case Analysis) | 个案三维度分析（规范/事实/政策）与类案实证编码统计 | `references/case_study_method.md` |
| 9 | 规范审查 (Norm Review) | 学术规范、法条/案号/引注逐条核验与去 DOI 清洗 | `references/citation_rules.md` |
| 10 | 发表策略 (Publication Strategy) | 结合 `cnki-search journal` 真实影响因子/栏目数据匹配期刊与审稿预判 | `references/publication_strategy.md` |

## 十大操作系统模式速查

| 模式 | 典型触发词 | 参与智能体主链 | 关键参考与输出模板 |
| :--- | :--- | :--- | :--- |
| 1. 选题诊断 | 选什么题、题目好不好、选题诊断 | 选题诊断 →（可选）CNKI 饱和度初检 → 发表策略 | `assets/topic_diagnosis_template.md` |
| 2. 文献综述 | 写文献综述、梳理现状、检索文献 | 选题诊断 → **CNKI 检索** → 文献综述 → 规范审查 | `references/cnki_integration.md`、`assets/literature_review_template.md` |
| 3. 论文大纲 | 写大纲、搭框架、设计论文结构 | 选题诊断 + 理论框架 + 论证设计 → 协调者整合 | `references/argument_structure.md`、`assets/outline_template.md` |
| 4. 法教义学分析 | 法教义学分析、解释法条、规范分析 | **北大法宝检索（法条核验+判例验证）** + 理论框架 + 论证设计 + 案例分析 → 规范审查 | `references/doctrinal_research.md`、`references/pkulaw_integration.md`、`assets/doctrinal_analysis_template.md` |
| 5. 案例研究 | 分析案例、个案研究、类案实证 | **北大法宝检索（类案样本/原文）** → 案例分析 → 规范审查 | `references/case_study_method.md`、`references/pkulaw_integration.md`、`assets/case_study_template.md`、`assets/case_coding_template.md` |
| 6. 摘要写作 | 写摘要、生成摘要、润色摘要 | 理论框架 → 规范审查（200–300字单段陈述句、禁“本文”/第一人称、4–5词） | `references/abstract_writing.md`、`assets/abstract_writing_template.md` |
| 7. 全文初稿 | 写全文、完成初稿 | 全 10-Agent 协同（双库取证 → 框架论证 → 写作 → 规范审查） | 综合全部参考与模板 |
| 8. 规范审查 | 检查引用、规范参考文献、核验法条案号 | **CNKI 检索** + **北大法宝检索** → 规范审查 | `references/citation_rules.md` |
| 9. 论文审稿 | 帮忙看论文、模拟审稿、修改建议 | 选题 + 文献 + 理论 + 论证 + 规范 + 发表策略 | `assets/review_report_template.md` |
| 10. 发表策略 | 投什么期刊、投稿建议、期刊分析 | **CNKI 检索（`journal` 导航分析）** → 发表策略 | `references/publication_strategy.md`、`references/journals_cssci_law.md` |

## 证据安全与优雅降级铁律

1. **四不编造**：严禁编造论文文献、法律条文/司法解释、司法判例案号与裁判理由、实证统计数据。
2. **如实标注核验状态**：所有外部依据必须标注 `[原文核实]`、`[摘要参考]`、`[二手引用]` 或 `[需用户核实]`。
3. **CNKI 检索红线**：优先 CSSCI / 北大核心 / CLSCI 22 刊；所有输出引文必须清除 DOI 字段；PDF 下载须校验 `%PDF-` 文件头；遇登录或滑块验证码立即交由用户手动处理。
4. **北大法宝核验红线**：规范分析必核法条 `时效性=现行有效`；案例分析必读 `detail` 完整“本院认为”与“裁判结果”，严禁把列表摘要或法宝编者评析当作法院判词原文；学术实证抽样须公开检索条件、时间/地域范围与样本数，严禁只挑有利案例。
5. **环境缺失优雅降级**：若用户尚未安装 `ego lite`（`doctor` 返回 `INSTALL_EGO_LITE`）或未登录数据库，向用户说明安装/登录指引，同时允许在明确标注 `[需用户核实]` 的前提下继续完成选题、框架、方法论或基于用户本地材料的写作，绝不阻断主流程。
6. **大任务子智能体隔离**：多轮文献检索、批量案例采集与独立核验建议派子智能体完成并回传结构化 JSON/摘要，避免挤占主上下文。

## 参考文件与模板索引

- **方法论规范**：[core_principles.md](./references/core_principles.md)｜[doctrinal_research.md](./references/doctrinal_research.md)｜[case_study_method.md](./references/case_study_method.md)｜[argument_structure.md](./references/argument_structure.md)｜[abstract_writing.md](./references/abstract_writing.md)｜[citation_rules.md](./references/citation_rules.md)｜[publication_strategy.md](./references/publication_strategy.md)｜[journals_cssci_law.md](./references/journals_cssci_law.md)
- **双库与 Zotero 集成**：[cnki_integration.md](./references/cnki_integration.md)｜[pkulaw_integration.md](./references/pkulaw_integration.md)｜[setup-zotero-mcp.md](./references/setup-zotero-mcp.md)
- **输出模板**：[topic_diagnosis_template.md](./assets/topic_diagnosis_template.md)｜[literature_review_template.md](./assets/literature_review_template.md)｜[outline_template.md](./assets/outline_template.md)｜[doctrinal_analysis_template.md](./assets/doctrinal_analysis_template.md)｜[case_study_template.md](./assets/case_study_template.md)｜[case_coding_template.md](./assets/case_coding_template.md)｜[abstract_writing_template.md](./assets/abstract_writing_template.md)｜[review_report_template.md](./assets/review_report_template.md)
