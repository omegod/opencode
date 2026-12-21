# Rune 桌面端发布流程

在 `v2-omg-rune` 上维护 Rune fork 迭代与发布，`v2-omg` 保留 Electron 稳定线。2026-12-21 起，临时迁移分支 `rune` 已合并回 `v2-omg-rune` 并停止作为发布分支，仅保留为历史引用；后续迭代和发布均使用 `v2-omg-rune`。每次发布新增 `v<上游版本>-fork.<序号>.md`，记录上游基线、变更、验证、构建、核验和发布结果。同一基线递增序号。

## 构建前

1. 在 `packages/desktop` 运行 `bash scripts/guardrails.sh`，构建后用真实窗口检查主题、分组和提供商。版本注入只用于打包，不提交 Cargo 版本变动。
2. 提交源码和版本文档，建立同名 annotated tag，推送分支和 tag 到 `omegod/opencode`。已发布的 tag 不复用。

## 构建与核验

- macOS arm64：在 `packages/desktop` 运行 `apps/desktop/scripts/build-fork-mac.sh <版本>`（输出目录可选）。脚本注入版本、构建内置 CLI（`--skip-web-ui`）、打包 ZIP/DMG 并生成 `latest-mac.yml`，随后恢复 `Cargo.toml`/`Cargo.lock`。检查主程序与内置 CLI 的版本，运行 `codesign --verify --deep --strict OpenCode.app`、`codesign -d --verbose=2`（确认 `Authority=RedixDevCert`）和 `hdiutil verify opencode-desktop-mac-arm64.dmg`。
- 核对 `latest-mac.yml` 的版本、文件名、字节数和 Base64 SHA-512，记录安装包 SHA-256。
- Windows x64：本轮不发布。安装包未签名，仅在需要时另行构建为手动安装包，不进入自动更新。

## macOS 打包提速

`fork.1` 和 `fork.2` 的构建日志中，Cargo 都只重编了 `opencode-desktop`，分别耗时 6 分钟和 9 分 03 秒。这两个数字仅包含 Rust 构建。

`fork.3` 实测：`release-quick` 热缓存构建 Cargo 2 分 15 秒、整包 2 分 55 秒（冷构建 10 分 06 秒 / 10 分 48 秒）。产物与 `release-thin` 体积相同，已通过版本、签名和 DMG 校验。脚本默认仍是 `release-thin`（跨 crate Thin LTO，运行期略快）；日常发布按需单次指定 `release-quick`。

在 `packages/desktop` 中可单次选择 `release-quick`。以下示例使用独立输出目录，版本号按本次发布替换：

```bash
version=2.6.4-fork.3
time env OPENCODE_RUNE_PROFILE=release-quick \
  apps/desktop/scripts/build-fork-mac.sh "$version" "$TMPDIR/opencode/fork-release-3"
```

- [脚本](../../packages/desktop/apps/desktop/scripts/build-fork-mac.sh)默认使用 `release-thin`。按 [Cargo 配置](../../packages/desktop/Cargo.toml)，它启用跨 crate Thin LTO、使用 4 个代码生成单元；`release-quick` 关闭跨 crate LTO、使用 16 个单元。两者都保留优化等级 3、完整发布功能和签名流程。移除环境变量即可恢复默认配置。
- 保留 `target/release-quick/`。换工作树或首次切换配置要重新编译依赖。分别记录首次构建和下一次小改动发布的 Cargo 耗时、打包总耗时、主程序和安装包大小。比较启动和滚动体验后再决定是否修改默认值。沿用发布配置的 `incremental = false`，仓库曾记录依赖升级后增量链接失败。
- 后续可分别计时 CLI、Rust、签名、ZIP 和 DMG。若压缩耗时明显，可在签名和核验完成后并行制作 ZIP 和 DMG，等待两者都成功后再写更新清单。CLI 与 Rust 并行需要先拆开 CLI 构建和装入 App 的步骤，并观察并行时的内存占用。目前脚本仍串行执行。

## 发布

在 `omegod/opencode` 按 tag 创建草稿，上传 macOS 安装包、归档及 `latest-mac.yml`。核对提交和附件后发布，检查 `releases/latest` 与 `releases/latest/download/latest-mac.yml`。在版本文档回填结果及发布链接。
