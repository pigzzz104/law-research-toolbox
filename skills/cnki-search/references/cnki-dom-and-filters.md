# 中国知网 (CNKI) 实测页面结构、检索字段与核心来源手册

本手册记录经 `ego-browser` 实测验证的 CNKI `kns8s` 与 `navi.cnki.net` DOM 结构、字段代码及 CLSCI 22 种法学核心期刊名录。

## 1. 核心入口 URL

| 功能 | 入口 URL | 说明 |
| :--- | :--- | :--- |
| 高级检索（统一入口） | `https://kns.cnki.net/kns8s/AdvSearch` | 通过顶部 `a[name="classify"]` 切换文献库 |
| 文献详情页 | `https://kns.cnki.net/kcms2/article/abstract?v=...` | `v=` 参数具会话时效，应在同 TaskSpace 连续访问 |
| 出版来源导航（期刊分析） | `https://navi.cnki.net/knavi/journals/index` | 查影响因子、收录等级、最新栏目与目录 |

## 2. 文献库分类与检索字段代码

### 2.1 `--type` 文献库映射
- `journal`（默认）：点击 `a[name="classify"]` 文本 `学术期刊`，解锁核心来源复选框
- `thesis`：`学位论文`
- `doctor`：`博士`
- `master`：`硕士`
- `all`：`总库`

### 2.2 `--field` / `--field2` 字段代码（`.reopt .sort-list li[data-val]`）

| 代码 | 中文名 | 推荐用途 |
| :--- | :--- | :--- |
| `TKA` | 篇关摘 | **法学文献综述首选**，同时覆盖篇名、关键词与摘要 |
| `SU` | 主题 | 默认综合检索字段，覆盖面最广 |
| `TI` | 篇名 | 精准锁定核心主题论文，噪音最小 |
| `KY` | 关键词 | 检索作者标引关键词 |
| `FT` | 全文 | 查特定法条编号、专有名词或判例案号提及 |
| `AU` / `FI` | 作者 / 第一作者 | 追踪领域权威学者发文 |
| `AF` | 作者单位 | 追踪特定法学院校/科研机构成果 |
| `LY` | 文献来源 | 按刊名精准限定（可直接用 `--journal "<刊名>"`） |
| `AB` | 摘要 | 仅在摘要内检索 |
| `FU` | 基金 | 查国家社科基金/教育部项目成果 |
| `CLC` | 分类号 | 如法学 `D9`、民商法 `D923` |

## 3. 核心来源类别复选框（`--source`，仅 `--type journal`）

| CLI 参数值 | DOM `input[key]` | 页面标签 |
| :--- | :--- | :--- |
| `CSSCI` / `CSI` | `CSI` | CSSCI |
| `HX` / `北大核心` | `HX` | 北大核心 |
| `AMI` | `AMI` | AMI |
| `SCI` / `SI` | `SI` | SCI来源期刊 |
| `EI` | `EI` | EI来源期刊 |
| `CSCD` / `CSD` | `CSD` | CSCD |
| `WJCI` | `LYBSM` | WJCI |

时间范围输入框：学术期刊频道使用 `input[placeholder="起始年"]` / `input[placeholder="结束年"]`（直接填 4 位年份，如 `2024`）；总库/学位论文频道使用 `#datebox0` / `#datebox1`（如 `2024-01-01`）。

排序控件：`#orderList li`（`relevance` 相关度、`date-desc` 发表时间、`cite-desc` 被引、`download-desc` 下载）。

## 4. 内置 CLSCI 22 种法学核心期刊（`--clsci`）

开启 `--clsci` 时自动勾选 `CSSCI`，并在结果提取阶段对来源刊名精确匹配以下 22 种 CLSCI 法学核心期刊（`isClsci: true`）：

1. 《中国社会科学》 2. 《中国法学》 3. 《法学研究》 4. 《中外法学》 5. 《法学家》 6. 《法商研究》 7. 《现代法学》 8. 《法律科学（西北政法大学学报）》 9. 《政法论坛》 10. 《法制与社会发展》 11. 《政治与法律》 12. 《环球法律评论》 13. 《比较法研究》 14. 《法学评论》 15. 《行政法学研究》 16. 《中国刑事法杂志》 17. 《法学》 18. 《华东政法大学学报》 19. 《当代法学》 20. 《政法论丛》 21. 《法律适用》 22. 《国家检察官学院学报》

## 5. 详情页与期刊导航关键 DOM

- **详情页**：标题 `.wx-tit h1`、作者 `#authorpart a`、单位 `.orgn a`、摘要 `#ChDivSummary`、关键词 `.keywords a`、刊名卷期页码 `.top-tip`、下载按钮 `#pdfDown` / `#cajDown`。
- **期刊导航**：搜索框 `#txt_1_value1`、按钮 `#btnSearch`、卡片 `.re_brief`（含复合/综合影响因子与详情链接）、详情页徽章 `.journalType span`、基础信息 `#J_sumBtn-params p` / `.hostUnit`、最新栏目 `#CataLogContent dt`、目录文章 `#CataLogContent dd`。
- **验证码识别**：CNKI 使用与北大法宝相同的腾讯滑块 `#tcaptcha_transform_dy`（常驻 `top: -1000000px` 隐藏预加载），由共享 `ego-runtime.mjs` 的 `detectVisibleCaptcha()` 过滤真实可见弹窗。
