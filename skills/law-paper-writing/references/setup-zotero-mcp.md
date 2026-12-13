# 可选强推荐：配置 `zotero-mcp` 实现法学文献一键入库

本工具箱采用 **“强推荐 + 智能联动 + `.ris` 兜底”** 策略：
- **未安装 `zotero-mcp` 时**：`cnki-search cite` 会自动导出标准 `.ris` / `.bib` 书目文件，可在 Zotero、EndNote、NoteExpress 中直接双击导入，工具箱零报错开箱即用。
- **安装 `zotero-mcp` 后**：Agent 可直接调用 `zotero_add_item`、`zotero_attach_file`、`zotero_search_items` 等 MCP 工具，将知网检索到的结构化元数据与验真后的 PDF 全文**一键写入本地 Zotero 文库**，并在写作阶段直接检索你自己的 Zotero 笔记与 PDF 批注。

---

## 一、前置准备

1. 安装桌面端 **Zotero 7+**（<https://www.zotero.org/>）。
2. **手动开启本地 API（必需步骤，不可跳过）**：
   - 打开 Zotero 桌面端：**设置（Settings）→ 高级（Advanced）**；
   - 手动勾选 **「允许此计算机上的其他应用程序与 Zotero 通讯」**（勾选后下方会显示 `可用于 http://localhost:23119/api/`）；
   - 首次通过 `zotero-mcp` 执行写入时，Zotero 会弹出本地写入授权提示框，请点击 **「始终允许（Always Allow）」**（授权后设置界面中会出现「清除写入授权」按钮）。

   ![Zotero 本地 API 设置开关](./images/zotero-local-api-setting.png)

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

## 四、工具箱联动效果（实测标准调用链）

启用后，Agent 可直接将 **CNKI 学术论文** 与 **北大法宝案例/法规** 连同官方原件一键写入本地 Zotero 文库：

0. **强制前置检查（自动后台启动 Zotero）**：调用任意 `zotero_*` MCP 工具前，先运行：
   ```text
   node "<cnki-dir>/scripts/cnki.mjs" ensure-zotero
   # 或 node "<pkulaw-dir>/scripts/pkulaw.mjs" ensure-zotero
   ```
   脚本会先探测 `127.0.0.1:23119`（运行态与本地 API 权限）；若 Zotero 未运行，将自动在后台静默启动（macOS 使用 `open -g -j -a Zotero.app`，Windows 使用隐藏窗口分离进程启动 `zotero.exe`，支持环境变量 `ZOTERO_APP_PATH` 自定义路径）并等待本地 API 就绪后再继续。
1. **CNKI 学术论文入库**（`cnki.mjs detail` 自带标准 `cslJson` 字段）：
   - 调用 `zotero_add_item(source=JSON.stringify(item.cslJson), source_type="csl_json", collections=[...], tags=item.keywords, attach_mode="none")` 写入完整元数据（含中文作者、期刊/学校、卷期页码、摘要与 URL）；
   - 下载并验真 PDF 后，调用 `zotero_attach_file(item_key, file_path="<PDF绝对路径>", link_mode="import")` 挂载原文（亦可用 `source_type="bibtex"` 批量导入 `refs.bib`）。
2. **北大法宝案例 / 法规入库**（`pkulaw.mjs detail` 自带 `zoteroPayload` 字段）：
   - 先调用 `zotero_add_item(source=JSON.stringify(doc.zoteroPayload.cslJson), source_type="csl_json", collections=[...], tags=doc.zoteroPayload.tags, attach_mode="none")` 创建 `case` 或 `statute` 条目；
   - 紧接调用 `zotero_update_item(item_key, fields=doc.zoteroPayload.updateFields)` 补齐 `zotero-mcp` 在法律类型下未自动映射的原生字段（案例：`caseName`/`court`/`dateDecided`；法规：`nameOfAct`/`dateEnacted`）；
   - 下载官方 `.doc`/`.pdf`/`.txt` 原件后，调用 `zotero_attach_file(item_key, file_path="<原件绝对路径>", link_mode="import")` 挂载附件。
3. **写作期批注复用**：撰写论文时 Agent 可直接通过 `zotero_search_items` / `zotero_get_annotations` 读取你已精读标亮过的文献与批注。
