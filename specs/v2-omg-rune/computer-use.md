# Computer Use：DeepSeek Harness → OpenCode Rune

状态：已封存，未合入 `v2-omg-rune`，未发布。原型保存在独立分支 `v2-omg-compute-use`，基线为 `v2-omg-rune` 的 `8c5984fffd`（封存时由临时分支 `rune` 合并迁回）。开发版基础操作曾获确认，但用户评估当前实现仍不成熟，暂停开发、验收和发布；以下设计与验证记录仅作为以后恢复工作的依据。Windows 保留平台提供方边界，另行验收。用户已回滚旧实现，本次不依赖、修改或安装用户 Skill。

## 封存快照（2026-12-21）

- 分支：`v2-omg-compute-use`。未合入 `v2-omg-rune`，未生成正式包或发布，不随 fork 主线交付。
- 已完成的开发原型：标准 CUA 程序工具、官方 DSH 运行时与 macOS Helper、Rune 显式连接和授权卡片、时间线、实时预览与动画、PTC、子任务委派。PTC、委派和系统输入默认关闭。
- 封存前验证：运行时 19 项、Core 3 项、CLI 1 项离线检查通过；基础操作曾获用户确认。检查未调用付费模型。
- 未完成或未验收：用户判断整体尚不成熟；最新界面、真实窗口预览和动画、原生拖动授权引导、真实任务均未通过验收；真实付费模型对照未测试；Node 和 Helper 的正式分发、嵌套签名、升级恢复与权限归属未核对；Windows 未实现。
- 恢复开发需先从 `v2-omg-rune` 建立新版分支并重新验收，不直接把本分支合并入主线。运行时依赖不入库，按 `packages/plugin-computer-use/runtime/setup.sh` 安装与构建。

## 依据与范围

- [DSH master 9e7a0955611d0ce6ad198b8b750cbb90ee1d120b](https://github.com/deepseek-ai/deepseek-harness/tree/9e7a0955611d0ce6ad198b8b750cbb90ee1d120b/packages/computer-use)，2026-12-17，npm `0.3.0-rc.4`。本地 DSH 工作目录较旧且有未提交更改，保持不动。升级要同步比对源码、模型可见描述、协议、快照和原生包。
- 以 `packages/bundle/web-app/cua.patch.yml`、`packages/computer-use/{computer-use,cua,cua-macos,cua-animations,app-cast}` 为桌面基准。`cua-mcp` 提供无模型的启动与对照样本，独立使用它不覆盖桌面体验。保留 DeepSeek、Cua AI 的 MIT 及图标 ISC 声明；原生包、Node 和帧传输 SDK 分别核对分发条款。
- 首选固定官方包及其持久 Node 运行时；运行时独立于 Bun 服务和 Rune，按需启动，不调用另一个模型。OpenCode 负责主模型、工具权限、会话历史、模型附件、停止和界面。只对明确连接的本地桌面开放，禁止借远端服务器、无人值守任务或过期连接控制本机。按实验功能分阶段开放，关闭后撤回工具、指引和活动资源，保留有效授权。

## 模型与执行契约

1. 标准模式只直接注册 `cua_run_code`（`codemode: false`）。按上游注册结果传递 `code`、`description` 和 `timeoutMs`。固定只读文件沙箱，移除升级参数与相关指引。每个 Agent 独立持久 TypeScript REPL，顶层 await、全局 cua、仅绑定 tools.cua、inspect 选择性输出文本和图片。保留 App、Window、变量，重置后明确告知丢失的状态。禁止把输入标作幂等或自动重放。
2. PTC 模式默认关闭。启用后保留 OpenCode 外层工具名 `cua_run_code`，内部由 DSH 的 PTC 注册器和持久 Node 运行时执行 `run_code`。使用 `connectCua(() => tools.cua)` 和当前调用的工具绑定，从 `./cua-bridge.mjs` 初始化，其他工具经 OpenCode 自身权限、取消和记录机制。两种模式的工具和指引互斥。
3. 复用 `cua/src/{guidance,tool-registration,index}.ts`、`cua-macos/src/guidance.ts` 和 `tool-registry-ptc/src/ptc.ts` 生成的指导与工具参数。记录品牌、宿主入口、沙箱等必要差异。按实际可见工具加入 Session Instructions，切换配置、模型或压缩上下文后更新，撤销时通知。保留用户确认、隐私、拒绝后停止、屏幕内容不可信、操作后验证规则。`held-inputs.ts` 和 `recent-activity.ts` 的提醒需在后续模型调用前送达。
4. 保留 25 项 macOS 操作：getCapabilities、listApps、findApps、getApp、launchApp、listWindows、show、activate、getState、listActions、getActionSchema、performAction、invoke、setValue、selectText、typeText、paste、pressKey、sendKeyEvent、mouseMove、click、toggleMouse、drag、scroll、screenshot。优先后台 AX 操作，依次考虑恢复窗口、解释后激活、经批准的系统输入。`dispatched` 只表示派发，必须读回验证。
5. 每个应用句柄共享最近一次 AX 快照。读取失败清除旧快照；截图独立。保留 `showDiff`，默认深度 50、5000 个元素；AX/截图/普通请求超时 3/5/30 秒。大树在程序中筛选。绝对坐标对应最终送模图片像素，避免 OpenCode 二次缩图；相对坐标为 0–999 千分比。窗口尺寸变化使截图映射失效；无视觉能力时提供原版错误并保留 AX。

## 授权与生命周期

- 首次 getApp 的介绍、应用授权、系统输入授权分别呈现。Rune 专用卡片支持图标、风险提示、允许、拒绝、记住选择。审批经受保护的 `experimental.computer-use` RPC 返回；普通自动批准和 Code Mode 都不能代答。默认 30 秒倒计时，关注会话或卡片交互时取消计时，超时不保存拒绝。介绍超时仍待下次展示；手动确认后同次应用审批不超时。
- 应用授权先于启动、读取和输入。按应用身份、会话和用户决定保存。按 DSH `ApplicationAccess.revoke` 语义，「新会话重新询问」移除保存的始终允许，已授权会话保留访问权；要立即停止操作可停止任务或断开连接。「重新询问」清除拒绝记录，仍须授权。
- 只有本机顶层会话可直接连接，窗口每 15 秒续租，60 秒到期。子任务委派默认关闭。打开后，Core 仅沿当前运行中的 `subagent` Job 链解析已连接的根会话，普通分叉、历史子会话和已结束任务不继承。子任务使用独立变量和句柄，不能申请新授权或系统输入。活动列表汇总根会话及受托应用；App Cast 按上游规则只跟踪当前连接会话的窗口。
- 系统输入请求默认关闭，同时从描述及参数中隐藏；启用后需本会话明确批准，每次显式选择。修改系统输入、PTC 或委派设置会重连，清空变量、句柄和系统输入许可。预览与动画热更新保留当前程序环境。
- 用户静默要求及最长等待：show 键盘 500/2000 ms，activate 键盘 1000/4000 ms，系统键鼠全部输入 500/1000 ms。30 秒窗口活动监控提示用户或其他 Agent 干预。失效、遮挡、锁屏、用户活动与拒绝分别处理；不确定的输入绝不重放。取消、失败、断连、重置和退出释放持有键鼠；无法确认释放时阻止进一步操作。正常持续持有需向模型报告。

## Rune 体验与交付

- 设置页：总开关、辅助功能和屏幕录制、责任应用图标与原生拖动引导、刷新和重试、已保存授权及重置、预览与动画默认开、系统输入请求默认关。首次介绍和授权卡在输入区显示。状态采用显式状态机。
- 时间线：一条程序记录下按顺序展示子操作、计数、图标、快捷键、本地化摘要、执行中/完成/失败/停止、详情与原图。会话活动按最近使用排列，区分运行、空闲、结束。预览帧不进入模型上下文；诊断日志不输出截图和用户输入。
- 原生动画跟随 `operation-prepare`、`operation-submit` 和完成事件。保留穿透边框、虚拟鼠标、点击和拖动、减弱动态效果。预览跟随目标窗口，15 FPS、最多 3 窗、最小 80 pt、长边默认 360、范围 240–720；支持拖动缩放、关闭、失败重试、空闲 60 秒及回合结束 10 秒收起。验证 DSH 帧 SDK 与 Rune IOSurface 传输的边界，不能假设 Electron 接收器可直接使用。
- 在 `packages/desktop` 运行 `OPENCODE_DEV_CUA=1 scripts/dev-fast.sh`。脚本指向本仓库 CLI，启用 `computer_use` 实验开关和独立本地服务，数据库为 `opencode-computer-use.db`，不安装 Dev.app。使用固定 Node `v24.24.0` 和 DSH macOS Helper。分发前仍需核对运行时分发条款、嵌套签名、升级恢复及权限归属。

## 阶段和验收

| 阶段 | 可核对的完成条件 |
| --- | --- |
| P0 基准 | 固定源码与依赖；无模型运行；验证 Helper、沙箱、分发与预览依赖 |
| P1 执行 | 25 项能力及持久对象；上游 `snapshots/session/cua-run-code` 两次程序、13 次子调用、文本、图片、差分与持有键鼠 |
| P2 模型 | 比对实际模型请求中的提示词、描述、参数、图片与提醒；验证工具开关、模型切换和上下文压缩 |
| P3 权限 | 首次介绍、应用及系统输入审批、超时、撤销、会话隔离、停止和异常清理 |
| P4 展示 | 对照 `apps/web/tests/cua-{run-code,permissions,optin}.e2e.ts` 验收设置、展开、详情及活动 |
| P5 反馈 | 验证动画时序、窗口预览、切换、失败及资源释放 |
| P6 PTC | 与 `cua-ptc`、`cua-run-code-ptc` 及 scoped 记录比对，验证权限与组合调用 |
| P7 交付 | 同模型同初态真实任务对照，签名打包及升级验证 |

先在服务端进行无付费回放，补充 `cua-native`、`cua-native-delegated`、`cua-approval-timeout`、`cua-posttool-block` 等场景。Rune 仅通过实际运行和界面场景验收。真实任务需先确认模型费用预算；在隔离测试应用验证中文编辑、多窗口、菜单、遮挡、Retina、接管和中断，记录成功率、错目标、前台干扰、模型调用、token 与耗时。每阶段记录证据，缺失项保持待验收。

## 封存前验证记录

- 用户曾确认基础操作可用。历史会话的 14 条程序记录共 35 个子操作，均含摘要和操作元数据。已修正独立工具行被误分为「问题」的展示逻辑，执行中及历史记录均可显示「电脑操作」、摘要和计数，展开后可看代码、步骤、输出及返回的截图。
- `packages/plugin-computer-use/runtime`：`bin/node --test --test-timeout=25000 test/*.test.mjs`，19 项通过。覆盖六套官方程序回放、权限和超时、接管提示、委派、输入释放、PTC 绑定、模拟 Helper 与 App Cast。3200×2000 的模拟截图缩至 2000×1250，窗口尺寸变化后旧像素坐标失效。预览由官方 companion 和帧 SDK 经 IOSurface 快照、Mach 端口交给 Rune；独立合成帧验证过帧序和像素。
- `packages/core`：`bun run script/test.ts test/tool-computer-use.test.ts`，3 项通过，覆盖实际模型请求构造、图片字节、桌面审批隔离、PTC 与真实 Job 取消后复用子会话。`packages/cli`：`bun test --timeout 30000 test/service.test.ts -t 'Computer Use'`，1 项通过。均未向模型提供商发出请求。
- 用户最终评估当前实现仍不成熟，暂停验收并封存。以上离线检查不等于界面、真实任务或正式发布验收。
