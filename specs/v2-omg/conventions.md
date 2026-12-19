# v2-omg 维护约定

本文件汇总跨版本重复出现的上游合并、fork 特性保留、i18n 与验证约定。版本文档只记录当次的具体改动与结果。

## 上游合并

- 只合并官方已发布 tag，不直接合并 `upstream/dev` 上的未发布提交。
- 使用 merge commit，不 rebase fork 提交；合并前可建 `backup/pre-<version>` 或 `merge-<version>` 分支。
- 仓库版本跟随上游 tag；根与各 workspace 的 `package.json` 版本字段一律取上游，fork 不维护版本差异。
- 合并后运行 `bun install`，只补回 fork 需要的依赖（如 `@dnd-kit/helpers@0.5.0`）。
- `packages/client` 与 `packages/plugin` 重新执行 `bun run generate`；`packages/client` 的 `check:generated` 必须通过。
- 冲突按文件处理：fork 功能文件逐块人工合并，不整体 `--ours` / `--theirs`；版本、依赖与 `CHANGELOG.md` 跟随上游。
- 上游删除但 fork 仍在使用的文件（如 `providers/credentials/*`）补回并适配新类型；上游删除且 fork 已不再引用的文件随上游删除。

## 上游合并后必须保留的 fork 特性

- 经典按项目分组侧栏（`ProjectGroupSidebar` / `ProjectTabList` / `grouped-tab-item` / `project-groups.ts`）。
- 两行自定义提供商入口（OpenAI compatible / Anthropic）与配置型提供商的编辑、移除。
- `oc-2-translucent` 主题、vibrancy 取色与半透明 shell。
- 底部「思考中 · 最新行」滚动行（经典与 New timeline）。
- `omegod/opencode` 更新源与 `electron-builder.local.ts` 本地打包配置。
- `Config.Patch.provider` 及其 core / client 生成结果。
- 分组侧栏的项目本地顺序 `projectOrder` 与折叠持久化 `tabs.projectGroups`。

## i18n

- fork 定制文案只维护英语（`en`）和简体中文（`zh`）。
- 其他语言（含繁体中文 `zht`）随上游，不添加或覆盖 fork 文案；缺少的键回退英文。
- 上游新增键默认不补翻译；fork 独有的 key 必须同时补 `en` 与 `zh`。
- pairing、UI、gui-plugins 的简中按现有方式保留。

## 验证

- 根目录 `bun run check` 通过；`oxlint` 的 JS 插件需要 Node ≥ 24。
- 改动 GUI 包时运行 `bun run lint:changed`。
- 包级单测与 e2e keepers 通过；已知本机 macOS 键位差异、headless 剪贴板差异与 core 环境失败不修改测试。
- 发版前按 [release-process.md](./release-process.md) 核验。
