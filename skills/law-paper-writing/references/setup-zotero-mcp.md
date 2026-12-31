# 选配指南：配置 `zotero-mcp-server` 实现法学文献入库

本工具箱按本地只读、本地写入与离线导出分路径运行：
- **未安装 Zotero MCP 或本地写入受阻时**：CNKI 文献通过 `cnki.mjs cite` 导出标准 `.ris`/`.bib`；北大法宝与元典的案例和法规通过每条结果自带的 `zoteroPayload.cslJson` 与 `zoteroPayload.offlineRis`（`TY - CASE` / `TY - STAT`）保存，绝不把法律条目塞入 CNKI 期刊导出器。
- **安装 `zotero-mcp-server` 后**：Agent 可读取你已有的 Zotero 文献与批注，或在通过写入模式与去重校验后，将结构化元数据与验真原件写入本地 Zotero 文库。

---

## 一、前置准备

1. **安装 Zotero 桌面端**：前往 <https://www.zotero.org/> 安装。仅做本地只读检索与批注读取需 **Zotero 7+**；执行本地写入与挂载附件需 **Zotero 10+** 并完成本地写入授权。
2. **手动开启本地 API**：
   - 打开 Zotero 桌面端 **设置 -> 高级**；
   - 勾选 **「允许此计算机上的其他应用程序与 Zotero 通讯」**，勾选后下方显示 `可用于 http://localhost:23119/api/`；
   - 首次通过 `zotero-mcp` 写入时，在 Zotero 弹窗点击 **「始终允许」** 保存本地写入授权，授权后设置页会出现「清除写入授权」按钮。

   ![Zotero 本地 API 设置开关](./images/zotero-local-api-setting.png)

3. 安装 Python 包管理器 **`uv`**，官网为 <https://docs.astral.sh/uv/>：
   - macOS：`brew install uv` 或 `curl -LsSf https://astral.sh/uv/install.sh | sh`
   - Windows PowerShell：`powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"`

---

## 二、安装 `zotero-mcp-server`

请务必安装支持本地写入的 PyPI 包 **`zotero-mcp-server`**，切勿误装同名只读包 `zotero-mcp`。安装后暴露的命令名仍为 `zotero-mcp`：

```text
uv tool install zotero-mcp-server
```

验证命令已就绪：
- macOS：`command -v zotero-mcp`
- Windows PowerShell：`Get-Command zotero-mcp`

---

## 三、配置到 AI Agent

> 本插件不在插件级 `mcp_config.json` 中强绑 Zotero MCP，避免未安装 `uv` 或 Zotero 时报错或与已有配置重名。

### Antigravity

编辑 `~/.gemini/config/mcp_config.json`：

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

> 若 macOS 下客户端未继承 `~/.local/bin` PATH，请将 `"command"` 填为绝对路径，例如 `"/Users/<你的用户名>/.local/bin/zotero-mcp"`；若采用按需运行，请写 `"command": "uvx", "args": ["--from", "zotero-mcp-server", "zotero-mcp"]`。

### Claude Code / Cursor / 其他支持 MCP 的客户端

在对应客户端的 MCP 配置文件中加入相同的 `"zotero"` 条目，重启客户端后生效。

---

## 四、三态前置门控与实测入库流程

### 0. 按操作类型分级核验
- **本地只读操作**：执行 `zotero_search_items`、`zotero_get_item_metadata`、`zotero_get_annotations` 前，仅需运行 `ensure-zotero` 确认 `readReady: true`，不要求写入授权。
- **本地写入操作**：执行 `zotero_add_item`、`zotero_update_item`、`zotero_attach_file` 前，按以下顺序核验：
  1. 先运行 `node "<cnki-dir>/scripts/cnki.mjs" ensure-zotero` 或 `node "<pkulaw-dir>/scripts/pkulaw.mjs" ensure-zotero`，确认桌面端已启动且 `readReady: true`。
  2. 再调用 `zotero_write_capabilities` 核实实际写入模式与目标文库；若未获本地写入授权，按需调用 `zotero_authorize_local_writes`。
  3. **60 秒负缓存恢复**：若此前在 Zotero 未启动期间已经调用过 `zotero_write_capabilities` 并失败，`zotero-mcp-server` 会将失败结果缓存 60 秒；启动 Zotero 后须等待满 60 秒或重连 MCP 再复查，不得据此误判不支持写入。
  4. **拦截云端静默误写与桌面同步**：本地归档任务仅允许 `Mode: local`。若 `zotero_write_capabilities` 返回 `hybrid` 或纯云端 Web API 且未获用户明确授权，立即中止写入并改用离线导出。此外，若归档材料包含未公开案件原件或涉密文件，须同时提醒用户检查 Zotero 桌面端 **设置 -> 同步** 是否开启自动文件同步；无法确认仅本地留存时，仅保留本地文件路径并暂停调用 `zotero_attach_file`。
- **用户显式授权的远程 Web API 场景**：当用户明确指定写入云端文库时，可跳过本地 `ensure-zotero`，按授权目标库执行。

### 1. 入库前查重与断点续办清单
- `zotero-mcp-server` 的 CSL-JSON 导入仅按 DOI 判重；本工具箱清除 DOI 且法律条目无 DOI，写入前必须先按各条记录输出的 `dedupeQuery` 调用 `zotero_search_items` 检索候选条目，并通过 `zotero_get_item_metadata` 回读核对标题、作者或法院、文书类型、日期、条号或 `extra` 来源标识，确认同一文献、文书或法条后直接复用 `item_key`。
- 批量入库建议在本地工作目录记录续办清单，主键为 `libraryId + collectionKey + dedupeKey`，记录 `item_key`、`metadataVerified`、附件文件名与 SHA-256 指纹。中断续办前先调用 `zotero_get_item_children(item_key)` 检查已有附件，确认缺失后再执行 `zotero_attach_file`。

### 2. CNKI 学术论文入库
- 仅对通过完整性校验的条目调用 `zotero_add_item(source=JSON.stringify(item.cslJson), source_type="csl_json", collections=[...], tags=item.keywords, attach_mode="none")`。
- 仅在下载文件通过格式验真后调用 `zotero_attach_file(item_key, file_path="<PDF绝对路径>", link_mode="import")`。

### 3. 北大法宝与元典案例/法规入库及日期回读校验
1. 先调用 `zotero_add_item(source=JSON.stringify(doc.zoteroPayload.cslJson), source_type="csl_json", collections=[...], tags=doc.zoteroPayload.tags, attach_mode="none")` 创建 `case` 或 `statute` 条目。
2. 紧接调用 `zotero_get_item_metadata(item_key)` 回读原生字段，构造仅包含缺失项的补丁：优先补齐 `doc.zoteroPayload.updateFields` 中的 `caseName`/`court` 或 `nameOfAct`；**仅当回读原生日期字段 `dateDecided` 或 `dateEnacted` 为空时**，才合并 `doc.zoteroPayload.conditionalDateFields` 调用 `zotero_update_item`。
3. 更新后再次调用 `zotero_get_item_metadata(item_key)` 核对日期字段与预期值一致且无重复拼接，例如不存在 `"2026-12-09 2026-12-09"`。校验失败立即停止挂附件，保留 `item_key` 向用户报告。
4. 元数据校验通过且下载文件验真通过后，再调用 `zotero_attach_file(item_key, file_path="<原件绝对路径>", link_mode="import")`。
