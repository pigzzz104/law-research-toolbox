# 法学论文写作多智能体系统 (`law-paper-writing`)

本技能基于何海波《法学论文写作》、中国政法大学《法学论文写作：方法与技巧十讲》、王雨磊《学术论文写作与发表指引》、四川大学《学术论文写作概论》四部权威法学写作教材构建，采用 **10-Agent 双库检索协同架构**：

- **学术文献引擎**：协同 `cnki-search`（中国知网，覆盖 CSSCI/北大核心/CLSCI 22 刊检索、去 DOI 引文、RIS/Zotero 联动、期刊影响因子与最新目录、PDF 验真下载）
- **规范与判例引擎**：协同 `pkulaw-search`（北大法宝，覆盖现行有效法律法规核验、16 维司法案例筛选、段落限定检索、全文/本院认为/裁判结果核验与官方 Word/PDF/TXT 下载）
- **文献管理联动**：推荐选配 `zotero-mcp`（详见 [references/setup-zotero-mcp.md](./references/setup-zotero-mcp.md)），未安装时自动导出标准 `.ris`/`.bib` 兜底

## 10-Agent 团队

1. **协调者 Agent**：识别需求模式、分派协作任务、把控四不编造证据安全红线
2. **选题诊断 Agent**：评估真问题、意义、可驾驭性与文献饱和度
3. **CNKI 检索 Agent**：调用 `cnki-search` 执行学术文献检索、筛选、引文生成与期刊分析
4. **北大法宝检索 Agent**：调用 `pkulaw-search` 执行法条时效核验、指导性/高院判例提取与类案实证采样
5. **文献综述 Agent**：文献聚类、脉络梳理、共识分歧识别与研究缺口提炼
6. **理论框架 Agent**：概念界定与法教义学体系建构
7. **论证设计 Agent**：搭建法律论证链条与论文结构大纲
8. **案例分析 Agent**：开展个案三维度分析与类案编码统计
9. **规范审查 Agent**：按中国法学会引注规范 / GB/T 7714 核验法条、案号与文献引注
10. **发表策略 Agent**：结合 CNKI 期刊导航真实影响因子、收录级别与最新栏目匹配投稿目标

## 10 大工作模式

1. 选题诊断（`topic_diagnosis`）
2. 文献综述（`literature_review`）
3. 论文大纲（`outline_building`）
4. 法教义学分析（`doctrinal_analysis`）
5. 案例与类案实证研究（`case_study`）
6. 核心期刊摘要写作（`abstract_writing`）
7. 全文初稿撰写（`full_draft`）
8. 规范与引注审查（`norm_review`）
9. 模拟外审与修改建议（`paper_review`）
10. 目标期刊与发表策略（`publication_strategy`）

完整操作指令与参考文件索引请参阅 [SKILL.md](./SKILL.md)；工具箱整体安装与前置依赖说明请参阅插件根目录 [README.md](../../README.md)。
