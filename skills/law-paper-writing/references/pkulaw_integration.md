# 北大法宝法条与司法判例检索集成规范（基于 `pkulaw-search`）

本规范用于指导 **北大法宝检索 Agent** 与 **案例分析 / 理论框架 / 规范审查 Agent** 在法学论文写作中调用同工具箱内的 `pkulaw-search` 技能（基于 `ego lite`），补齐「法条规范核验 + 判例实证取证」闭环。

---

## 一、学术写作三大核心接入场景

将 `<pkulaw-dir>` 替换为 `pkulaw-search` 技能实际目录：

### 1. 法教义学分析：规范识别与现行有效性核验（模式 4）
- **目的**：核实拟解释的法律条文、司法解释确属**现行有效**，核对最新修正年份与法释编号（如 `法释〔2024〕11号`），防止误引已废止旧法。
- **推荐命令**：
  ```text
  node "<pkulaw-dir>/scripts/pkulaw.mjs" search --space-id <ID> --keep-space \
    --db law --q "<法条或司法解释关键词>" \
    --filter "效力位阶=司法解释" --filter "时效性=现行有效" --limit 10
  ```
- **引注格式化**（对照 `references/citation_rules.md`）：
  - 法律：`《中华人民共和国公司法》（2023年修订）第54条。`
  - 司法解释：`最高人民法院《关于大型企业与中小企业约定以第三方支付款项为付款前提条款效力问题的批复》（法释〔2024〕11号）第1条。`

### 2. 法教义学判例验证与个案研究（模式 4 / 模式 5）
- **目的**：检索权威判例检验学说与教义方案在司法实践中的真实分歧与裁判趋势。
- **检索阶梯**：优先 `参照级别=指导性案例` / `参考案例` / `公报案例` / `典型案例`，其次按 `法院级别=最高人民法院` / `高级人民法院` 叠加 `--section "法院认为"` 精准过滤起诉状噪音：
  ```text
  node "<pkulaw-dir>/scripts/pkulaw.mjs" advanced --space-id <ID> --keep-space \
    --fulltext "<核心规范或争议概念>" --section "法院认为" \
    --filter "法院级别=高级人民法院" --sort date-desc --limit 15 --out "<abs>/cases_list.json"
  ```
- **全文核验**：必须对入选判例运行 `detail --urls-file "<abs>/cases_list.json" --out "<abs>/cases_detail.json"`，通读完整 `courtView`（本院认为）与 `holding`（裁判结果），严禁只看列表摘要。

### 3. 类案实证研究：无偏样本采集与编码（模式 5）
- **学术实证纪律（区别于诉讼代理）**：
  - **严禁选择性偏误**：学术论文的实证类案分析不得只挑支持作者观点的判例，必须在论文中完整交代**数据库来源（北大法宝）、检索式、检索日期、案由/审级/时间筛选条件、初始样本数、剔除标准与最终有效样本数**。
  - **样本编码落表**：结合 `detail` 输出的 `fields`、`courtView`、`holding`，按 [assets/case_coding_template.md](../assets/case_coding_template.md) 建立编码表（案号、审理法院、审级、审结年份、核心事实要素、引用法条、裁判立场类型、裁判结果）。
  - **原始文书留档**：核心代表性判例可通过 `download --format pdf --keep-fields true --keep-related false` 导出官方原件存档备查。

### 4. 规范审查：案号与引注反查（模式 8）
- 对论文草稿中已有的案号，使用 `advanced --case-no "<案号>"` 逐一核实真实审理法院、审结年份与文书类型，统一转换为法学引注格式：
  - 普通裁判文书：`参见最高人民法院（2021）最高法知民终819号民事判决书。`
  - 公报/指导性案例：`参见最高人民法院指导案例第XX号：《……》。` / `参见《……案》，载《最高人民法院公报》20XX年第X期。`

---

## 二、法宝学术核验四条红线

1. **严禁把评析/编者按当法院判词**：当 `detail` 返回 `hasEditorial: true` 时，务必区分法宝编辑撰写的【裁判要旨】/【评析】与法院原始判决正文；引用学理评析应如实标注出处，不可归于法院说理。
2. **双引号原文 100% 逐字核对**：直接引述判决原文不得增删改字，删节处规范使用省略号。
3. **不漏看裁判结果与后续审级**：核查是否存在二审改判或再审推翻一审观点的情形，避免误引已被撤销的裁判理由。
4. **防风控限流与元典智库回退**：调用北大法宝须坚持单并发串行、先精筛再抓 5–8 篇详情。若北大法宝触发限流进入冷却期（`actionRequired: "FALLBACK_TO_YUANDIAN"`）、用户未安装 `ego lite` 或无北大法宝账号，立即回退至 `pkulaw-search` 内置的 `scripts/yuandian.mjs`（或已挂载的原生 `yuandian` MCP 工具）继续完成法条检索、类案检索与 `hall-detect` 引用幻觉校验；若两者均未配置，如实说明并标注 `[需用户核实]`，不阻断论文写作主流程。首次配置元典 Token 参见 `pkulaw-search/references/setup-yuandian-mcp.md`。

---

## 三、Zotero 入库联动（已配置 `zotero` MCP 时可选）

`pkulaw.mjs detail` 返回的每条案例或法规自带 `zoteroPayload`（含 `cslJson`、`updateFields`、`tags`），可按以下流程直接归档到本地 Zotero：
1. **前置检查**：调用任何 `zotero_*` MCP 工具前，先执行 `node "<pkulaw-dir>/scripts/pkulaw.mjs" ensure-zotero` 检查 Zotero 运行态与本地 API（未运行时自动后台启动并等待就绪）；
2. 调用 `zotero_add_item(source=JSON.stringify(doc.zoteroPayload.cslJson), source_type="csl_json", tags=doc.zoteroPayload.tags, attach_mode="none")` 创建 `case` 或 `statute` 条目；
3. 紧接调用 `zotero_update_item(item_key, fields=doc.zoteroPayload.updateFields)` 补齐原生法律字段（案例：`caseName`/`court`/`dateDecided`；法规：`nameOfAct`/`dateEnacted`）；
4. 若已通过 `pkulaw.mjs download` 下载官方 `.doc`/`.pdf`/`.txt` 原件，调用 `zotero_attach_file(item_key, file_path="<abs>", link_mode="import")` 挂载附件。详见 [setup-zotero-mcp.md](./setup-zotero-mcp.md)。
