# 北大法宝 V6 页面结构、高级检索字段与筛选维度手册

本手册记录经 `ego-browser` 实测验证的北大法宝 V6 DOM 结构、参数映射与交互规则，供调试脚本或扩展自定义检索逻辑时查阅。

## 1. 频道入口 URL

| 频道 | 普通检索页 | 高级检索页 | 详情页前缀 |
| :--- | :--- | :--- | :--- |
| 司法案例（`--db case`） | `https://www.pkulaw.com/case` | `https://www.pkulaw.com/advanced/case/pfnl` | `/pfnl/<id>.html` |
| 法律法规（`--db law`） | `https://www.pkulaw.com/law` | `https://www.pkulaw.com/advanced/law/chl` | `/chl/<id>.html` |

## 2. 高级检索表单字段（`/advanced/case/pfnl`）

高级检索为 Vue + ElementUI 表单（容器 `.adv-form-wrap`），每个文本字段均支持 2 组关键词输入（单框最多 3 个词，用空格分词）及组间逻辑关系（`并且` | `或者` | `不含`）：

| CLI 参数 | 页面字段 | `input[name]` | 说明 |
| :--- | :--- | :--- | :--- |
| `--title` / `--title2` / `--title-op` | 标题 | `Title` | 适合精准锁案由、主题或指导性案例名称 |
| `--fulltext` / `--fulltext2` / `--fulltext-op` | 全文 | `FullText` | 核心检索框，配合 `--section` 或 `--proximity` |
| `--section` | 全文段落范围 | 只读下拉（默认 `不限`） | 可选：`不限`、`审理经过`、`辩方观点`、`诉讼请求`、`争议焦点`、`法院查明`、`法院认为`、`裁判结果` |
| `--proximity` / `--distance` | 词距限定 | 只读下拉（默认 `同篇`）+ `input[type=number]` | 仅 `--section 不限` 时有效；可选：`同篇`、`同段`、`同句`、`间隔`（需配 `--distance <字数>`） |
| `--case-no` / `--case-no2` / `--case-no-op` | 案号 | `CaseFlag` | 支持直接按案号精确反查核验，如 `(2025)沪01民终13108号` |
| `--gist` / `--gist2` / `--gist-op` | 裁判要点 | `CaseGist` | 命中指导性案例、参考案例、公报案例的提炼要旨 |
| `--party` / `--party2` / `--party-op` | 当事人 | `Party` | 检索特定主体涉诉记录 |

提交按钮：`button.function-btn.el-button--primary`（提交后高级表单会自动收起并在下方渲染结果列表与左侧聚类树）。

## 3. 左侧聚类筛选维度对照表（`--filter "维度=值"`）

支持多次传入 `--filter`，脚本会按顺序依次点击展开并累加过滤。既可传中文维度名，也可直接传底层 `searchname`。

### 3.1 司法案例（16 维）

| 中文维度名 | 传统页 `searchname`（`/case`） | 常用值示例 |
| :--- | :--- | :--- |
| `案由` | `CategoryIntegration` | `民事`、`刑事`、`行政`、`执行` |
| `参照级别` | `CaseGrade` | `指导性案例`、`参考案例`、`公报案例`、`典型案例`、`参阅案例`、`评析案例`、`优秀案例`、`经典案例`、`应用案例`、`法宝推荐`、`普通案例` |
| `案件类型` | `CaseClass` | `民事案件`、`刑事案件`、`行政案件`、`执行案件`、`管辖案件` |
| `专题分类` | `SubjectClassSpecialType` | `涉民营企业`、`建设工程`、`金融担保`、`民间借贷`、`个人信息保护` |
| `法院级别` | `CourtGrade` | `最高人民法院`、`高级人民法院`、`中级人民法院`、`基层人民法院`、`专门人民法院` |
| `审理法院` | `LastInstanceCourt` | 省/直辖市或具体法院名，如 `上海市`、`北京市` |
| `审理程序` | `TrialStep` | `一审`、`二审`、`再审`、`再审审查与审判监督` |
| `文书类型` | `DocumentAttr` | `判决书`、`裁定书`、`决定书`、`调解书` |
| `审结年份` | `LastInstanceDate` | `2026`、`2025`、`2024` |
| `结果类型` | `CaseResultType` | `驳回上诉`、`改判`、`发回重审` |
| `标的额` | `AmountOfSubject` | 标的区间标签 |
| `案件受理费` | `CaseAcceptanceFeeNum` | 受理费区间标签 |
| `刑罚` | `PenaltyCodes` | 刑事案件适用 |
| `文书篇幅` | `WordNum` | 篇幅区间标签 |
| `公开类型` | `NoPublicReason` | 公开类型标签 |
| `开庭公告` | `AnocsInfoList` | 开庭公告维度 |

### 3.2 法律法规（7 维）

| 中文维度名 | 传统页 `searchname`（`/law`） | 常用值示例 |
| :--- | :--- | :--- |
| `相关提示` | `RelatedPrompted` | `本月新颁`、`本月生效`、`本月时效变更` |
| `效力位阶` | `EffectivenessDic` | `法律`、`行政法规`、`司法解释`、`部门规章` |
| `专题分类` | `SpecialType` | `民法典`、`涉民营企业` |
| `制定机关` | `IssueDepartment` | `全国人民代表大会`、`全国人大常委会`、`国务院`、`最高人民法院` |
| `时效性` | `TimelinessDic` | `现行有效`、`废止或失效`、`已被修改` |
| `法规类别` | `Category` | `民法商法`、`经济法`、`诉讼与非诉讼程序法` |
| `公布年份` | `IssueDate` | `2026`、`2025`、`2024` |

### 3.3 折叠树展开差异（实测避坑）

- **普通检索页（`/case`、`/law`）**：折叠树为 `a.fold[searchname="<name>"]`，点击展开后选项注入 `ul[portid="<name>port"] a`。切勿点击 `a.classtitle`。
- **高级检索页（`/advanced/...`）**：左侧为 `.left-tree-content`，未展开的维度包含 `.noShow-tree-content`，必须在检索提交后直接调用 `.noShow-tree-content .add_icon` 的 `.click()` 才会加载该维度的统计子节点。

## 4. 排序与翻页

- **高级检索排序（`--sort`）**：控件为 `.el-dropdown-link`（文本 `排序：↓ 审结日期`），通过 `aria-controls` 关联下拉菜单，包含 `↓ 审结日期`（`date-desc`）、`↑ 审结日期`（`date-asc`）、`↓ 综合推荐`（`relevance`）。
- **翻页（`--page <N>`）**：支持直接点击页码按钮或向页码跳转框回车跳转。

## 5. 官方文档下载机制（`download`）

司法案例（`/pfnl/`）与法律法规（`/chl/`）详情页共享同一官方下载面板 `.fullDownload .down-content`：

| `--format` | 对应单选控件 | 产出文件扩展名 |
| :--- | :--- | :--- |
| `word`（默认） | `#tool-word` (`fullWord`) | `.doc` |
| `wps` | `#tool-wps` (`fullWps`) | `.wps` / `.doc` |
| `pdf` | `#tool-pdf` (`fullPdf`) | `.pdf` |
| `txt` | `#tool-txt` (`fullTxt`) | `.txt` |
| `html` | `#tool-hyper` (`fullHyper`) | `.html` |
| `pure` | `#tool-pure` (`fullPure`) | 纯净版文本/文档 |

附加选项：`#cbkKeepFields`（`--keep-fields`，默认 `true`）、`#cbkKeepRelatedFile`（`--keep-related`，默认 `false`），确认按钮 `#linkDownload`。通过 `ego-browser` 的 `page.waitForEvent("download")` + `download.saveAs(absPath)` 落盘，默认保留法宝官方建议文件名（含法宝引证码，如 `(FBM-CLI.C.580326897).doc`）。

## 6. 登录态与验证码判定机制

- **登录态识别**：核查顶部导航区域账号标识（如 `carsi...`、`.user-name`、`退出`）及是否缺少“登录”按钮或处于 `login/passport/carsi/sso` 页面。
- **人机验证识别**：仅当腾讯滑块容器（`iframe[src*="captcha"]`、`#tcaptcha_transform_dy`）实际位于可视视口内、尺寸大于 `120×100` 且祖先链均无 `display:none / visibility:hidden / opacity<0.1` 时判定为真验证码，自动排除常驻页脚的 `y=-1000000` 隐藏预加载 iframe。
