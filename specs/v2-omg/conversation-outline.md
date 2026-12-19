# 会话大纲

随 `v2.5.1-fork.2` 发布。设置 → 实验性 → 会话大纲，默认关闭，按应用设置持久化。

## 展示与数据范围

- 仅在当前居中的消息区域宽度至少 864px、起始侧可用空间至少 56px、已有至少两条可导航提问时显示。留白由消息区域宽度、`--container-session` 和 24px 正文内边距计算；Wide 模式可能需要更宽的窗口。
- 首次请求紧凑模式 40 条消息，其他模式 20 条，常规向上翻页 20 条。单位是消息记录，不是问答轮数。见 `packages/app/src/runtime/server/runtime.tsx` 和 `packages/client/src/solid/data.ts`。
- 按时间线投影的 `UserMessage` 行建索引，排除待投递输入。启用且宽度允许时，若正文中的提问不足 20 条且还有历史，按 `type: "user"` 倒序查询最近 20 条有效提问，排除撤回范围。这是首屏目标，不是目录上限。索引请求失败时保留已加载项。经典、新版和扁平 Code Mode 共用同一接入点。
- 仅有索引时只预览提问。点击后通过 `session.message.loadMore` 逐页加载到目标，不预取全部正文。等待期间高亮目标，150ms 后显示标记；改点、手动滚动或退出会话取消待处理定位。加载超时（30 秒）或失败时提示重试。
- 短线间距 10px，悬停时按距离放大 2.6、1.7、1.25 倍。预览使用 OpenCode HoverCard，鼠标打开/关闭延迟 120/80ms，提问最多两行、回复最多三行。回复取文本内容，跳过工具和推理。无独立回复的相邻提问可共享最后一条的回复，遇到其他可见行停止。
- 目标已加载后使用时间线原有的 `jumpToMessage` 直接定位，无滚动动画或落点闪烁。跟随最新时高亮末项，脱离跟随后用标题下的虚拟行定位阅读项。目录自身按固定行高虚拟化，额外渲染上下各 6 项。

## 维护边界

`packages/app/src/session/outline/` 包含组件、样式、交互状态、索引和分页定位。`screen.tsx` 传递原有跳转入口；`timeline/message-timeline.tsx` 组合投影与开关；`timeline/virtualizer.tsx` 提供可视区挂载点和首行查询。设置模型、实验性页面、搜索索引及英简中文案位于 app 内。没有新增依赖、协议或服务端变更。

## 验证记录

- `bun run check`、`bun run lint:changed HEAD`、新增模块 Prettier 检查通过。已用 `bun run dev:desktop` 启动 Electron 开发实例。
- 改动前 Strobe 在 `origin/dev` 隔离工作树安装 `tree-sitter-powershell` 时缺少 C++ `functional` 头文件，随后找不到 Vite，未取得性能基线。
- 初版已由用户验证。新增的 20 条索引、跨页定位与中断待用户验收。此次 Strobe 基线工作树仍缺少 Vite，未生成性能对比。
