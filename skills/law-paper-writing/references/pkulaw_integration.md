# 北大法宝法条与司法判例检索集成规范（基于 `pkulaw-search`）

本规范用于指导 **北大法宝检索 Agent** 与 **案例分析 / 理论框架 / 规范审查 Agent** 在法学论文写作中调用同工具箱内的 `pkulaw-search` 技能，完成法条规范核验与判例实证取证。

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
4. **防风控限流、元典回退与外发脱敏**：调用北大法宝须坚持单并发串行、先精筛再抓 5–8 篇详情。若北大法宝触发限流进入冷却期、用户未安装 `ego lite` 或无北大法宝账号，立即回退至 `scripts/yuandian.mjs` 或原生 `yuandian` MCP 完成法条与类案检索；调用 `hall-detect` 或原生 `yuandian_hall_detect` 前，默认仅提交脱敏后的结构化法律引用标识，严禁直接向外部服务发送未脱敏论文草稿、当事人信息或涉密材料，确需发送全文须先告知目标主机并取得用户授权。首次配置元典 Token 参见 `pkulaw-search/references/setup-yuandian-mcp.md`。

---

## 三、Zotero 入库联动与离线兜底

`pkulaw.mjs detail` 与 `yuandian.mjs` 返回的每条案例或法规自带 `zoteroPayload`，含 `cslJson`、`updateFields`、`conditionalDateFields`、`dedupeKey`、`dedupeQuery`、`tags` 与 `offlineRis`：
1. **分级前置检查**：本地写入前必须先运行 `node "<pkulaw-dir>/scripts/pkulaw.mjs" ensure-zotero` 确认 `readReady: true`，再调用 `zotero_write_capabilities` 核实本地写入模式，确认运行 Zotero 10+ 且非未经授权的 `hybrid` 或云端模式；若此前 Zotero 关闭态已触发 60 秒负缓存，须等待满 60 秒或重连 MCP 再复查。
2. **查重复用与日期回读校验**：写入前先按 `dedupeQuery` 调用 `zotero_search_items` 并回读核对案号、法院、文书类型、日期、条号或来源标识，命中同一文书或法条时复用 `item_key`。新建条目后必须先调用 `zotero_get_item_metadata(item_key)` 回读，再仅补写缺失的 `updateFields`，且仅当原生 `dateDecided` 或 `dateEnacted` 为空时才补写 `conditionalDateFields`，补写后再次回读确认日期无重复拼接；校验失败立即停止挂附件并保留 `item_key` 上报。
3. **验真原件挂载与同步检查**：仅对下载验真通过，即 `ok: true` 且 `formatVerified: true` 的原件，在用 `zotero_get_item_children` 核对未重复后调用 `zotero_attach_file`；涉密或未公开原件须先核实 Zotero 桌面端关闭文件云同步。
4. **法律条目离线兜底**：当 Zotero 本地写入不可用或被拒时，直接使用 `zoteroPayload.cslJson` 或 `zoteroPayload.offlineRis` 中带 `CASE` 与 `STAT` 类型的书目归档，严禁套用 CNKI 期刊导出器。详见 [setup-zotero-mcp.md](./setup-zotero-mcp.md)。
