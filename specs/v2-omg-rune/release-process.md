# Rune 桌面端发布流程

在 `rune` 上维护 Rune（`opencode` 主工作区；原 `v2-omg-rune` 工作树已迁移），`v2-omg` 保留 Electron 稳定线。每次发布新增 `v<上游版本>-fork.<序号>.md`，记录上游基线、变更、验证、构建、核验和发布结果。同一基线递增序号。

## 构建前

1. 在 `packages/desktop` 运行 `bash scripts/guardrails.sh`，构建后用真实窗口检查主题、分组和提供商。版本注入只用于打包，不提交 Cargo 版本变动。
2. 提交源码和版本文档，建立同名 annotated tag，推送分支和 tag 到 `omegod/opencode`。已发布的 tag 不复用。

## 构建与核验

- macOS arm64：在 `packages/desktop` 运行 `apps/desktop/scripts/build-fork-mac.sh <版本>`（输出目录可选）。脚本注入版本、构建内置 CLI（`--skip-web-ui`）、打包 ZIP/DMG 并生成 `latest-mac.yml`，随后恢复 `Cargo.toml`/`Cargo.lock`。检查主程序与内置 CLI 的版本，运行 `codesign --verify --deep --strict OpenCode.app`、`codesign -d --verbose=2`（确认 `Authority=RedixDevCert`）和 `hdiutil verify opencode-desktop-mac-arm64.dmg`。
- 核对 `latest-mac.yml` 的版本、文件名、字节数和 Base64 SHA-512，记录安装包 SHA-256。
- Windows x64：本轮不发布。安装包未签名，仅在需要时另行构建为手动安装包，不进入自动更新。

## 发布

在 `omegod/opencode` 按 tag 创建草稿，上传 macOS 安装包、归档及 `latest-mac.yml`。核对提交和附件后发布，检查 `releases/latest` 与 `releases/latest/download/latest-mac.yml`。在版本文档回填结果及发布链接。
