# 前置依赖 ego lite 安装与排障指南（macOS / Windows）

`pkulaw-search` 通过 `ego-browser` CLI 驱动用户的真实浏览器会话（保留个人账号与高校 CARSI 登录态）。**只需本机安装并初始化 ego lite 桌面应用即可运行，不强制要求额外安装 `ego-browser` Skill。**

官网地址：<https://lite.ego.app/>

---

## 1. 一键环境自检

执行技能内置的 `doctor` 命令检查 Node.js 版本、`ego-browser` 路径与管道运行态：

```text
node "<skill-dir>/scripts/pkulaw.mjs" doctor
```

当返回 `"ok": true` 时，表示环境已完全就绪。

---

## 2. Windows 安装与确认

> Windows 暂无一键安装脚本，需使用官方桌面安装包完成安装与首次初始化。

1. **下载安装**：前往 <https://lite.ego.app/> 下载 Windows 安装包并运行。
   - 若遇到 **Windows SmartScreen** 拦截弹窗，点击 **“更多信息（More info）”** → **“仍要运行（Run anyway）”**。
2. **完成首次 Onboarding**：安装后打开 `ego lite`，在图形界面完成首次引导（可按需选择从 Chrome/Edge 导入数据）。该步骤会自动将 `ego-browser` 注册到系统 `PATH`（默认位于 `%USERPROFILE%\.local\share\ego\active_version_dir\ego-browser.exe`，`pkulaw.mjs` 亦会自动兜底探测该路径）。
3. **重开终端刷新 PATH**：Windows 环境变量仅对新启动的进程生效，请关闭并重新打开终端 / IDE / Agent 客户端。
4. **验证命令可用**：
   - PowerShell：
     ```powershell
     Get-Command ego-browser
     ego-browser nodejs -e "console.log('ego-browser ready')"
     ```
   - Command Prompt（`cmd`）：
     ```bat
     where ego-browser
     ego-browser nodejs -e "console.log('ego-browser ready')"
     ```
   - 注意：PowerShell 与 `cmd` 不支持 `<<'EOF'` heredoc，请使用 `-e` 或直接通过 `node "<skill-dir>/scripts/pkulaw.mjs" doctor` 验证（脚本通过 Node.js `stdin` 管道与纯 ASCII 编码传输，不依赖 shell heredoc 或终端代码页）。

---

## 3. macOS 安装与确认

1. **下载安装**：前往 <https://lite.ego.app/> 下载对应架构（Apple Silicon arm64 / Intel x64）的 macOS 安装包（DMG），将 `ego lite.app` 拖入 `/Applications`。
   - 若 Gatekeeper 拦截首次启动，在 **系统设置 → 隐私与安全性** 中允许打开。
2. **完成首次 Onboarding**：打开 `ego lite` 完成引导，通常会将 `ego-browser` 注册至 `~/.local/bin/ego-browser`。
3. **验证命令可用**：
   ```bash
   command -v ego-browser
   ego-browser nodejs -e "console.log('ego-browser ready')"
   ```
   - 若 `command -v ego-browser` 未找到，请将 `~/.local/bin` 加入 `PATH`（`export PATH="$HOME/.local/bin:$PATH"`）；`pkulaw.mjs` 也会自动兜底探测 `~/.local/bin/ego-browser`。

---

## 4. Linux 平台说明

`ego lite` 目前无官方 Linux 安装包。如在 Linux 环境下运行 `doctor`，会返回 `actionRequired: "UNSUPPORTED_PLATFORM"`，请关注 <https://lite.ego.app/> 了解后续平台支持情况。

---

## 5. 升级旧版 ego lite

如果 `ego-browser` 已存在，但 `doctor` 返回 `actionRequired: "UPGRADE_EGO_LITE"`（如 `Unknown command`），在征得用户同意后运行：

```text
ego-browser upgrade
```

若旧版本不支持 `upgrade` 子命令，请前往 <https://lite.ego.app/> 重新下载覆盖安装。
