# 元典智库 MCP 回退接口首次配置指南（法条与类案检索回退）

当北大法宝 V6（`pkulaw.mjs`）遇到以下任一情形时，可无缝回退至 **元典智库开放平台 MCP**（`https://open.chineselaw.com/mcp`）完成法条检索、类案检索、全文提取与法律幻觉校验：

- 北大法宝触发限流风控（`rateLimited: true` / 进入防限流冷却期）或频繁弹出人机滑块；
- 本机未安装 `ego lite`（或处于 Linux 环境）；
- 暂无北大法宝账号权限，或需要自然语言**语义检索**法条/类案、按具体条号查询历史版本。

> **安全说明**：本技能包**不包含任何内置 API Token**。首次使用元典回退前，请按以下步骤申请并配置你自己的个人 Token，切勿将真实 Token 提交到公开代码仓库。

---

## 一、获取元典开放平台 API Token

1. 访问元典开放平台：<https://open.chineselaw.com/> 并注册/登录个人账号。
2. 在开放平台控制台创建或复制你的 **API Token**（通常以 `sk_` 开头）。
3. 元典开放平台提供免费赠送积分（可通过 `yuandian.mjs doctor` 或 `yuandian_get_user_balance` 免费查询余额，**查询余额不扣积分**）。

---

## 二、配置方式（任选其一，推荐方式一）

### 方式一：配置为 Agent 的全局 MCP 服务器（推荐，原生工具 + 回退脚本共用）

在你的 AI Agent 全局 MCP 配置文件（如 Antigravity 的 `~/.gemini/config/mcp_config.json`、Cursor 的 `~/.cursor/mcp.json` 或 Claude Code 的 `~/.claude.json`）的 `mcpServers` 中添加以下条目，将 `<YOUR_YUANDIAN_API_TOKEN>` 替换为你的真实 Token：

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

配置并重启 Agent 客户端后：
- Agent 可直接调用原生 `yuandian_*` MCP 工具；
- 本技能内置的 `scripts/yuandian.mjs` 也会**自动复用该配置文件中的 Token**，无需重复设置环境变量。

### 方式二：仅通过环境变量配置（适合纯 CLI / 无 MCP 客户端场景）

- **macOS / Linux（写入 `~/.zshrc` 或 `~/.bashrc`）**：
  ```bash
  export YUANDIAN_API_TOKEN="<YOUR_YUANDIAN_API_TOKEN>"
  ```
- **Windows（PowerShell 永久用户环境变量）**：
  ```powershell
  [Environment]::SetEnvironmentVariable("YUANDIAN_API_TOKEN", "<YOUR_YUANDIAN_API_TOKEN>", "User")
  ```
  设置后重新打开终端 / IDE 生效。

---

## 三、验证配置就绪

运行以下命令检查 Token 发现状态（仅显示脱敏前后缀，不打印明文）与剩余积分：

```text
node "<pkulaw-dir>/scripts/yuandian.mjs" doctor
```

当返回 `"ok": true` 并显示 `pointBalance` 时，元典回退通道即已就绪。`pkulaw.mjs doctor` 中的 `yuandianFallback.configured` 也会同步变为 `true`。

---

## 四、北大法宝 → 元典智库核心能力映射表

| 业务需求 | 北大法宝主命令（`pkulaw.mjs`） | 元典脚本回退命令（`yuandian.mjs`） | 原生 `yuandian` MCP 工具 |
| :--- | :--- | :--- | :--- |
| **权威/指导/参考案例检索** | `search --filter "参照级别=..."` | `search-case --mode authoritative --q "..." --sources 指导性案例` | `yuandian_search_authoritative_cases` |
| **普通案例 / 法院认为段检索** | `advanced --fulltext "..." --section "法院认为"` | `search-case --mode judicial --reasoning "..." --cited-law "..."` | `yuandian_search_judicial_cases` |
| **自然语言语义找类案** | —（关键词检索） | `search-case --mode semantic --q "..." --court-level 最高` | `yuandian_semantic_search_cases` |
| **案例全文与本院认为提取** | `detail --url "..."` | `case-detail --id <case_id> --kind qwal\|ptal --save-dir "<dir>"` | `yuandian_get_case_detail` |
| **法律法规关键词检索** | `search --db law --q "..."` | `search-law --mode regulation --name "民法典" --validity 现行有效` | `yuandian_search_laws_and_regulations` |
| **精准法条 / 语义查法条** | `search --db law` | `search-law --mode article\|semantic --q "..."` | `yuandian_search_legal_articles` / `yuandian_semantic_search_legal_articles` |
| **法规全文 / 单条历史版本** | `detail --url "<chl>"` | `law-detail --name "中华人民共和国民法典" --article "563" --save-dir "<dir>"` | `yuandian_get_law_or_regulation_detail` / `yuandian_get_legal_article_detail` |
| **法律引用幻觉核验** | 人工/反查案号 | `hall-detect --in "<草稿路径>"` | `yuandian_hall_detect` 仅限脱敏结构化引文 |

> **安全外发与归档提示**：
> - `yuandian.mjs` 默认仅允许向官方 HTTPS 端点 `https://open.chineselaw.com` 发送请求并禁止跨源自动重定向；自定义端点须显式传入 `--allow-custom-endpoint`。
> - `hall-detect` 对 `--in` 与 `--text` 均默认仅抽提结构化法律引用标识并执行敏感信息扫描，禁止将未脱敏草稿或保密材料直接传给脚本或原生 `yuandian_hall_detect`；外发原文必须先告知目标主机、取得用户授权并同时传入 `--allow-raw-text --confirm-external-send`。
> - 元典检索列表返回的 `url` 默认需登录查看；调用 `case-detail` / `law-detail` 后会标注 `shareAccess` 与 `shareExpiresAt`。
> - 如需长期留档或挂入 Zotero，请给 `case-detail` / `law-detail` 加上 `--save-dir "<绝对目录>"` 导出 `.txt` 原文，随后严格按 `setup-zotero-mcp.md` 执行 `ensure-zotero` -> `zotero_write_capabilities` -> 查重 -> `zotero_add_item` -> 回读校验并按需补写 `updateFields`/`conditionalDateFields` -> 再次回读日期无误后再挂载附件；写入受阻时直接保存 `offlineRis` 或 `cslJson`。
