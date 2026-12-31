# law-research-toolbox — 法学研究与论文写作全栈工具箱

基于统一跨平台浏览器自动化底座（Node.js ≥ 18 + **`ego lite`**，零 npm 依赖，支持 **macOS / Windows**）构建的双兼容 Antigravity Plugin / 多 Agent 技能包，完整覆盖法学研究与论文写作的 **「学术文献（CNKI）＋ 法律规范与司法判例（北大法宝）＋ 10-Agent 论文写作编排」** 证据铁三角。

---

## 包含技能（均支持独立拷出运行）

| 技能 | 定位 | 核心能力 |
| :--- | :--- | :--- |
| **`law-paper-writing`** | 顶层法学论文写作编排中枢 | 基于四部权威法学写作教材与上财法学去 AI 规范构建 10-Agent 协同体系，覆盖选题诊断、文献综述、大纲设计、法教义学分析、案例/类案实证研究、核心期刊摘要、初稿撰写、规范审查、模拟审稿与发表策略 10 大模式，内置支持校规动态覆盖的 `check-paper.mjs` 门禁与支持高校模板直接注入的 `export-docx.mjs` 原生 Word 导出器 |
| **`cnki-search`** | 中国知网自动化检索 | 学术期刊与学位论文高级检索、CSSCI/北大核心/AMI 与 CLSCI 核心刊参考名录筛选、详情元数据与去 DOI 引文、`.ris`/`.bib` 书目导出、CNKI 期刊导航影响因子与最新目录、带格式验真的全文下载 |
| **`pkulaw-search`** | 北大法宝 V6 自动化检索 + 元典智库回退 | 司法案例（16 维筛选、段落限定“法院认为/裁判结果”、词距检索）与法律法规（7 维筛选、现行有效性核验）、拟人防限流节流与冷却保护、官方 Word/WPS/PDF/TXT 下载，并内置 **元典智库 MCP** 作为限流或无浏览器时的法条与类案自动回退源 |

---

## 前置依赖与推荐配置

### 1. 必需依赖（运行检索与下载）
- **Node.js ≥ 18**（零第三方 npm 依赖）
- **ego lite**（提供 `ego-browser` CLI，支持 macOS / Windows，暂不支持 Linux）：
  1. 前往 <https://lite.ego.app/> 下载对应平台安装包并安装（Windows 遇 SmartScreen 选“更多信息 → 仍要运行”）；
  2. 打开 `ego lite` 完成首次 GUI Onboarding（自动将 `ego-browser` 注册至系统 `PATH`）；
  3. 重开终端/IDE 刷新 `PATH`。详细排障见 [setup-ego-lite.md](./skills/pkulaw-search/references/setup-ego-lite.md)。
- **数据库账号**：用户需本人在浏览器中手动登录中国知网与北大法宝（支持个人/律所账号、微信扫码或高校 CARSI / 校园网机构认证）。本工具**绝不代填密码、绝不绕过验证码**。

### 2. 推荐选配：`zotero-mcp-server` 文献入库与附件挂接
本插件未在 `mcp_config.json` 中强制绑定 Zotero MCP，避免未安装 `uv` 或 Zotero 时启动报错或与已有全局配置重名。

1. **开启 Zotero 本地 API**：本地只读需 **Zotero 7+**，本地写入与附件挂载需 **Zotero 10+**。打开 **设置 -> 高级**，勾选 **“允许此计算机上的其他应用程序与 Zotero 通讯”**，勾选后界面显示 `可用于 http://localhost:23119/api/`；首次本地写入时在 Zotero 弹窗点击 **“始终允许”** 完成写入授权：

   ![Zotero 本地 API 设置开关](./skills/law-paper-writing/references/images/zotero-local-api-setting.png)

2. 运行 `uv tool install zotero-mcp-server` 安装支持本地写入的包，安装后提供的命令名仍为 `zotero-mcp`，切勿误装只读包 `zotero-mcp`；
3. 在 Agent 的全局 `mcp_config.json` 中添加：
   ```json
   {
     "mcpServers": {
       "zotero": {
         "command": "zotero-mcp",
         "env": {
           "ZOTERO_LOCAL": "true"
         }
       }
     }
   }
   ```
- 本地只读检索仅需 `ensure-zotero` 确认 `readReady: true`；本地写入前须先运行 `ensure-zotero`，再调用 `zotero_write_capabilities` 核实本地写入模式，禁止未经授权切入 `hybrid` 或云端写入；
- 未安装或写入受阻时，知网文献可通过 `cnki.mjs cite --ris refs.ris` 导出 `.ris`/`.bib`，法宝与元典法律条目通过 `zoteroPayload.cslJson` 与 `zoteroPayload.offlineRis` 保留正确 `CASE`/`STAT` 类型离线归档。详见 [setup-zotero-mcp.md](./skills/law-paper-writing/references/setup-zotero-mcp.md)。

### 3. 强烈推荐选配：元典智库 MCP（北大法宝限流/无浏览器时的法条与类案回退源）
本插件**不内置任何 API Token**，也不在插件级 `mcp_config.json` 中强绑。当北大法宝触发限流风控、滑块受阻、未安装 `ego lite` 或需要自然语言语义找类案与按条号查法条时，可自动回退至 **元典智库开放平台 MCP**：

1. 前往 <https://open.chineselaw.com/> 注册登录并获取你的个人 API Token；
2. 在 Agent 的全局 `mcp_config.json` 中添加（将 `<YOUR_YUANDIAN_API_TOKEN>` 替换为你的真实 Token，或设置环境变量 `YUANDIAN_API_TOKEN`）：
   ```json
   {
     "mcpServers": {
       "yuandian": {
         "type": "http",
         "url": "https://open.chineselaw.com/mcp",
         "headers": {
           "Accept": "application/json, text/event-stream",
           "Authorization": "Bearer <YOUR_YUANDIAN_API_TOKEN>"
         }
       }
     }
   }
   ```
3. 运行 `node "<插件目录>/skills/pkulaw-search/scripts/yuandian.mjs" doctor` 验证连通与剩余积分（查询余额不扣费）。详细映射见 [setup-yuandian-mcp.md](./skills/pkulaw-search/references/setup-yuandian-mcp.md)。

---

## 安装方式

### 方式一：作为 Antigravity Plugin 整体安装（推荐）
将本仓库直接克隆到 Antigravity 插件目录即可自动发现并加载全部 3 个技能：

```bash
# 全局插件目录（推荐）
git clone https://github.com/pigzzz104/law-research-toolbox.git ~/.gemini/config/plugins/law-research-toolbox

# 或单项目插件目录
git clone https://github.com/pigzzz104/law-research-toolbox.git .agents/plugins/law-research-toolbox
```

### 方式二：跨 Agent 客户端按需拷贝单个或多个技能
本插件内每个工具技能均自带同源 `scripts/ego-runtime.mjs`，可直接将 `skills/` 下任意子目录（`law-paper-writing`、`cnki-search`、`pkulaw-search`）复制到：
- **Codex / Gemini CLI / Copilot CLI**：`~/.agents/skills/`
- **Claude Code**：`~/.claude/skills/`
- **Antigravity 单技能目录**：`~/.gemini/config/skills/`

---

## 快速环境验证（macOS / Windows 通用）

```text
node "<插件目录>/skills/cnki-search/scripts/cnki.mjs" doctor
node "<插件目录>/skills/pkulaw-search/scripts/pkulaw.mjs" doctor
```

返回 `"ok": true` 即表示 Node.js、`ego-browser` 管道与中文纯 ASCII 往返通道均已就绪（同时会汇报 `zotero-mcp` 探测状态）。

---

## 目录结构

```text
law-research-toolbox/
├── plugin.json
├── README.md
└── skills/
    ├── law-paper-writing/
    │   ├── SKILL.md
    │   ├── README.md
    │   ├── scripts/{check-paper.mjs, export-docx.mjs}
    │   ├── references/
    │   │   ├── cnki_integration.md
    │   │   ├── pkulaw_integration.md
    │   │   ├── setup-zotero-mcp.md
    │   │   ├── source-verbatim.md
    │   │   ├── de_ai_law_style.md
    │   │   └── ...四部教材写作规范、引注规范与 2025-2026 CSSCI 法学刊名录
    │   └── assets/
    │       └── ...8 套法学写作与实证案例编码模板
    ├── cnki-search/
    │   ├── SKILL.md
    │   ├── scripts/{ego-runtime.mjs, cnki.mjs}
    │   └── references/{setup-ego-lite.md, cnki-dom-and-filters.md}
    └── pkulaw-search/
        ├── SKILL.md
        ├── scripts/{ego-runtime.mjs, pkulaw.mjs, yuandian.mjs}
        └── references/{setup-ego-lite.md, pkulaw-dom-and-filters.md, legal-research-rigor.md, setup-yuandian-mcp.md}
```

## 合规与使用声明

本工具箱仅用于本地个人合法合规的学术研究与法律实务辅助。工具不存储任何账号密码、不绕过访问控制与验证码、内置请求节流；使用者须严格遵守中国知网（CNKI）、北大法宝用户协议及所属高校 CARSI 访问规范。
