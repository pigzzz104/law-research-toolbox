# 可选强推荐：配置 `zotero-mcp` 实现法学文献一键入库

本工具箱采用 **“强推荐 + 智能联动 + `.ris` 兜底”** 策略：
- **未安装 `zotero-mcp` 时**：`cnki-search cite` 会自动导出标准 `.ris` / `.bib` 书目文件，可在 Zotero、EndNote、NoteExpress 中直接双击导入，工具箱零报错开箱即用。
- **安装 `zotero-mcp` 后**：Agent 可直接调用 `zotero_add_item`、`zotero_attach_file`、`zotero_search_items` 等 MCP 工具，将知网检索到的结构化元数据与验真后的 PDF 全文**一键写入本地 Zotero 文库**，并在写作阶段直接检索你自己的 Zotero 笔记与 PDF 批注。

---

## 一、前置准备

1. 安装桌面端 **Zotero 7**（<https://www.zotero.org/>）并保持运行。
2. 在 Zotero 7 中开启本地 API：**设置（Settings）→ 高级（Advanced）→ 勾选“允许此计算机上的其他应用程序与 Zotero 通信”**。
3. 安装 Python 包管理器 **`uv`**（macOS / Windows 通用，<https://docs.astral.sh/uv/>）：
   - macOS：`brew install uv` 或 `curl -LsSf https://astral.sh/uv/install.sh | sh`
   - Windows（PowerShell）：`powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"`

---

## 二、安装 `zotero-mcp`

推荐通过 `uv tool install` 全局安装（跨平台，自动隔离 Python 环境）：

```text
uv tool install zotero-mcp
```

安装完成后运行以下命令验证（工具箱的 `doctor` 也会自动检测它）：

- macOS：`command -v zotero-mcp`
- Windows（PowerShell）：`Get-Command zotero-mcp`

---

## 三、配置到你的 AI Agent（MCP 配置示例）

> 本插件故意不将 `zotero-mcp` 写死在插件级 `mcp_config.json` 中，以免未安装 `uv` 或 Zotero 的用户启动报错，也避免与你已有的全局 `zotero` MCP 配置撞名。

### Antigravity（`~/.gemini/config/mcp_config.json`）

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

> 若 macOS 下 Antigravity 未继承 `~/.local/bin` PATH，可将 `"command"` 改为完整路径（如 `"/Users/<你的用户名>/.local/bin/zotero-mcp"`）；若未全局安装只想按需运行，可改为 `"command": "uvx", "args": ["zotero-mcp"]`。

### Claude Code / Cursor / 其他支持 MCP 的客户端

在对应客户端的 MCP 配置文件中添加与上述完全相同的 `"zotero"` 条目，重启客户端后即可生效。

---

## 四、工具箱联动效果

启用后，在执行 `law-paper-writing` 文献综述或 `cnki-search` 检索任务时：
1. `cnki.mjs detail` 返回的每篇文献自带 `zoteroItem` 字段；
2. Agent 自动调用 `zotero_add_item` 将论文写入指定集合，并在下载 PDF 后调用 `zotero_attach_file` 挂载原文；
3. 撰写论文时 Agent 还可直接通过 `zotero_search_items` / `zotero_get_annotations` 读取你已精读标亮过的文献批注。
