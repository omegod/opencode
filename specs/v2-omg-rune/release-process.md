# Rune 桌面端发布流程

在 `v2-omg-rune` 上维护 Rune，`v2-omg` 保留 Electron 稳定线。每次发布新增 `v<上游版本>-fork.<序号>.md`，记录上游基线、变更、验证、构建、核验和发布结果。同一基线递增序号。

## 构建前

1. 在 `packages/desktop` 运行 `bash scripts/guardrails.sh`，构建后用真实窗口检查主题、分组和提供商。版本注入只用于打包，不提交 Cargo 版本变动。
2. 提交源码和版本文档，建立同名 annotated tag，推送分支和 tag 到 `omegod/opencode`。已发布的 tag 不复用。

## 构建与核验

- macOS arm64：在 `packages/desktop` 运行 `apps/desktop/scripts/build-fork-mac.sh 2.6.4-fork.1`（替换为本次版本）。产物在仓库 `dist-fork/<版本>/`。检查主程序、Info.plist、内置 CLI 的版本，运行 `codesign --verify --deep --strict OpenCode.app` 和 `hdiutil verify opencode-desktop-mac-arm64.dmg`。
- Windows x64：tag 触发 [Fork Rune Windows](../../.github/workflows/fork-rune-windows.yml)，下载对应提交的 `rune-windows-x64`，确认 setup.exe、ZIP 和 tar.zst 均存在。未签名安装包仅供手动安装，不向需要官方签名的更新器提供自动替换包。
- 两端构建同版本的内置 CLI，使用 `--skip-web-ui`，不内嵌独立 Web 前端。核对 `latest-mac.yml` 的版本、文件名、字节数和 Base64 SHA-512，记录安装包 SHA-256。

## 发布

在 `omegod/opencode` 按 tag 创建草稿，上传两端安装包、归档及 macOS 更新清单。核对提交和附件后发布，检查 `releases/latest` 与 `releases/latest/download/latest-mac.yml`。在版本文档回填结果及发布链接。
