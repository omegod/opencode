# v2-omg 发版流程

本文件是 fork 发布的标准流程；版本文档只记录版本参数、产物大小、SHA-256 与当次核验结果。

## Rune 桌面（v2.6.x 起）

从 `rune-migration` 工作树的 `packages/desktop` 发版：

1. 在仓库根目录构建安装包：

   ```sh
   packages/desktop/apps/desktop/scripts/build-fork-mac.sh 2.6.1-fork.1
   ```

   默认使用 `release-thin`、自动检测 `RedixDevCert` 自签；需要完整 PGO release 时设置 `OPENCODE_RUNE_PROFILE=release`。
2. 产出目录包含 `OpenCode.app`、`opencode-desktop-mac-arm64.zip`、`opencode-desktop-mac-arm64.dmg`、`latest-mac.yml`。
3. 将 ZIP、DMG、`latest-mac.yml` 上传到 `omegod/opencode` 的 GitHub Release；Rune 更新器读取该 release 的 `latest-mac.yml`，旧 Electron 客户端的 electron-updater 也共用同一文件。
4. 核验：
   - `OpenCode.app/Contents/MacOS/OpenCode --version` 等于目标版本；
   - `codesign --verify --deep --strict` 通过；
   - `hdiutil verify` 通过；
   - `latest-mac.yml` 的 `sha512`/`size` 与同次 ZIP、DMG 一致；
   - 在 2.5.1-fork.2 上执行一次更新检查，确认能下载并启动 Rune。
5. 当前 fork 使用自签证书、无 Developer ID/Team ID，更新器已关闭 Gatekeeper 强制检查；系统首次打开仍需按 macOS 提示允许。

## Electron 旧线

以下流程仅用于维护 `v2.5.1` 及更早的 Electron 稳定线。


## 版本号

- 仓库版本跟随上游 tag；fork 不单独递增 `package.json` 的版本。
- 安装包与内置 CLI 使用 `<上游版本>-fork.<N>`（如 `2.4.5-fork.1`）。
- Release tag 早期沿用上游版本号（如 `v2.0.25`、`v2.2.0`），从 `v2.2.0-fork.2` 起使用 `-fork.N` 后缀。
- 版本号不在仓库里递增：`packages/desktop/package.json` 保持上游版本，打包时通过 `-c.extraMetadata.version` 注入。
- 打包通过 `OPENCODE_VERSION` 与 `-c.extraMetadata.version` 注入；`extraMetadata` 会同步 Info.plist、asar 内 `package.json`、`app.getVersion()` 与 `latest-mac.yml`。
- 发版顺序保持版本单调递增；不要事后给旧版本建 release，否则它可能成为 `releases/latest` 并触发回滚提示。

## 构建

1. 内置 CLI：`packages/cli` 下 `OPENCODE_CHANNEL=latest OPENCODE_VERSION=<版本> bun run build --single`，产物为 `dist/cli-darwin-arm64/bin/opencode`。
2. 桌面构建：`packages/desktop` 下 `OPENCODE_CHANNEL=prod OPENCODE_VERSION=<版本> bun run build`，脚本从 `packages/cli/dist` 复制 CLI 到 `resources/opencode-cli`。
3. 打包：清空 `packages/desktop/dist/` 后运行 `OPENCODE_CHANNEL=prod OPENCODE_VERSION=<版本> bunx electron-builder --mac --arm64 --publish never --config electron-builder.local.ts`。
4. `latest-mac.yml` 通常随打包自动生成；需要补生成或校验时使用 `script/make-latest-mac-yml.ts`（旧路径为 `packages/desktop/scripts/make-latest-mac-yml.ts`）。

本地打包配置（`electron-builder.local.ts`）的特殊项：

- `mac.icon` 固定 `resources/icons/icon.icns`：本机未装 Xcode 26，不能使用 Icon Composer 的 `icon.icon`。
- `mac.timestamp: "none"`：自签名、不公证，不需要 Apple 时间戳服务。
- `electronFuses.enableCookieEncryption = false`：避免自签名构建访问钥匙串；浏览器 cookie 回到明文，与 2.4.0 之前一致。

## 核验

- 应用 `CFBundleShortVersionString`、`CFBundleVersion` 与内置 `opencode-cli --version` 均为目标版本。
- `app-update.yml` 为 `omegod/opencode`、`github`、`latest` 渠道。
- `codesign --verify --deep --strict` 通过（`RedixDevCert`，无 TeamIdentifier）；DMG `hdiutil verify` 通过。
- `latest-mac.yml` 的 SHA-512 与大小同同次构建的 ZIP / DMG 一致。
- 需要时检查 fuse 读数（不同 electron-builder 版本会输出 `48` 或 `Disabled`，含义相同）。
- 记录 5 个资产的 SHA-256 与文件大小，写入对应版本文档。

## 发布

1. Release tag 使用目标版本，**不要勾 draft / prerelease**（否则 `releases/latest` 取不到，更新器报 `ERR_UPDATER_CHANNEL_FILE_NOT_FOUND`）。
2. 资产固定 5 个：DMG、ZIP、两个 blockmap、`latest-mac.yml`。
3. 先创建 draft，上传并核对资产，再发布；Release/tag 指向当次发布提交。
4. 发布后核对 `releases/latest` 与 `releases/download/<tag>/latest-mac.yml` 可下载。
5. 首次安装提示：本地 `RedixDevCert` 自签、未公证，macOS 需在「隐私与安全性」中允许打开。

## 已知环境限制

- `oxlint` 的 JS 插件需要 Node ≥ 24；Node 22.16 会报 `ERR_UNKNOWN_FILE_EXTENSION`。
- 本机未装 Xcode 26，只能使用预渲染 ICNS，不能打包 `icon.icon`。
- macOS 本地 e2e 存在 `Control` / `Meta` 键位差异与键位标签差异；CI 的 Chromium 配置不受影响。
