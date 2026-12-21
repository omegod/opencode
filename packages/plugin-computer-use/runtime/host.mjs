// Embedded composition based on DSH's cua-mcp profile and desktop provider (see LICENSE.deepseek).
// Only the registry and Agent lifecycle run here. No model adapter, model loop or MCP transport.
import { Context } from "@deepseek-ai/cordis"
import { createVolatile, updateVolatile } from "@deepseek-ai/cosmokit"
import AgentRegistry from "@deepseek-ai/dsh-agent"
import AgentLoop from "@deepseek-ai/dsh-agent-loop"
import AppCast from "@deepseek-ai/dsh-app-cast"
import LocalAttachmentStore from "@deepseek-ai/dsh-attachment-local"
import ComputerUseRegistry from "@deepseek-ai/dsh-computer-use"
import { contract } from "./contract.mjs"
import SandboxedFileSystem from "@deepseek-ai/dsh-fs-sandbox"
import LlmRuntime from "@deepseek-ai/dsh-llm"
import LocalSandboxProvider from "@deepseek-ai/dsh-sandbox-local"
import SandboxPolicyService from "@deepseek-ai/dsh-sandbox-policy"
import PersistedSessionDataService from "@deepseek-ai/dsh-session-data-persisted"
import SessionProjectionRegistry from "@deepseek-ai/dsh-session-projection"
import SessionStore from "@deepseek-ai/dsh-session-store"
import Storage from "@deepseek-ai/dsh-storage"
import LocalSubprocessRuntime from "@deepseek-ai/dsh-subprocess-local"
import SystemPrompt from "@deepseek-ai/dsh-system-prompt"
import ToolsService from "@deepseek-ai/dsh-tools"
import ApprovalService from "@deepseek-ai/dsh-user-approval"
import UserQuestionService, { UserQuestionError } from "@deepseek-ai/dsh-user-questions"
import WorkingDirectoryService from "@deepseek-ai/dsh-working-directory"
import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"

export async function openHost({ profile, provider, settings = {}, ask, action, systemInput = false, animations = true, preview = true, frames, screenshotTarget, ptc, delegation = false }) {
  const ctx = new Context()
  const home = await mkdtemp(join(tmpdir(), "opencode-cua-"))
  const close = async () => {
    await ctx.fiber.dispose()
    await rm(home, { recursive: true, force: true })
  }
  try {
    await mkdir(profile, { recursive: true, mode: 0o700 })
    ctx.provide("profileContext", { name: "opencode", dir: profile, home })
    // Persist only DSH's permission domain. Session history is owned by OpenCode.
    await ctx.plugin(Storage)
    await ctx.plugin(await import("@deepseek-ai/dsh-storage-json"), { root: join(profile, "storage") })
    await ctx.plugin(await import("@deepseek-ai/dsh-storage-domain"), { backend: "json" })
    await ctx.plugin(PersistedSessionDataService)
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SessionStore)
    await ctx.plugin(LocalAttachmentStore, { dshHome: home })
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(LocalSandboxProvider)
    await ctx.plugin(SandboxPolicyService, { mode: "read-only", workspaceRoot: home })
    await ctx.plugin(SandboxedFileSystem)
    await ctx.plugin(WorkingDirectoryService)
    await ctx.plugin(SystemPrompt, { personaPrefix: "" })
    await ctx.plugin(ApprovalService, { policy: "ask" })
    await ctx.plugin(UserQuestionService)
    await ctx.plugin(ToolsService)
    const entry = ptc ? "run_code" : "cua_run_code"
    if (ptc) {
      // The official initialization usually contains the installer's absolute path.
      await symlink(new URL(import.meta.resolve("@deepseek-ai/dsh-cua/bridge")), join(home, "cua-bridge.mjs"))
      const { default: NodePtcRuntime } = await import("@deepseek-ai/dsh-ptc-runtime-node")
      await ctx.plugin(NodePtcRuntime, ptc)
      await ctx.plugin(await import("@deepseek-ai/dsh-tool-registry-ptc"))
      ctx.provide("agentPresets", { composedPreset: () => "ptc" })
    } else {
      await ctx.plugin(await import("@deepseek-ai/dsh-tool-registry-native"))
    }
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(AgentRegistry)
    // OpenCode owns the job tree. Only the private host may assign a live
    // root; DSH still enforces consent and rejects delegated user questions.
    const roots = new WeakMap()
    const contracts = new WeakMap()
    ctx.provide("subagents", { rootOf: (agent) => roots.get(agent) ?? agent })
    await ctx.plugin(AgentLoop)
    await ctx.plugin(ComputerUseRegistry)
    await ctx.plugin(await import("@deepseek-ai/dsh-cua"), { blockSystemInput: !systemInput, blockAnimations: !animations, blockPreview: !preview })
    if (frames) {
      ctx.provide("frameForwarding", frames)
      const cast = ctx.plugin(AppCast)
      await cast.await()
    }
    if (!provider) await ctx.plugin(await import("@deepseek-ai/dsh-cua-animations"))
    const native = ctx.plugin(provider ?? (await import("@deepseek-ai/dsh-cua-macos")), {
      ...settings,
      offerSkill: false,
      blockSystemInput: !systemInput,
      requireSystemInputApproval: true,
      screenshotTarget: screenshotTarget ?? { longEdge: 2000, maxBytes: 2 * 1024 * 1024 },
    })
    await native.await()
    const textOnly = new WeakSet()
    ctx.tools.guard((execution) => {
      if (execution.name === "cua_run_code" && ("sandbox_permissions" in execution.arguments || "justification" in execution.arguments)) {
        return { reason: "Sandbox escalation is unavailable" }
      }
      if (execution.name === "cua" && execution.arguments.method === "screenshot" && textOnly.has(execution.agent)) {
        return { reason: "The active model cannot receive images. Use getAccessibilityTree() instead.", info: { name: "ComputerUseError", code: "IMAGE_UNSUPPORTED" } }
      }
    })
    ctx.on("user-questions/request", async (request, next) => {
      const [question] = request.questions
      if (!request.agent || request.questions.length !== 1 || !question.id.startsWith("cua-")) return next()
      const timeout = request.timeout?.id
      let expiresAt
      if (timeout) {
        for await (const event of ctx.userQuestions.watchTimeout(request.agent, timeout, request.signal)) {
          if (event.remainingMs !== undefined) expiresAt = Date.now() + event.remainingMs
          break
        }
      }
      request.signal.throwIfAborted()
      const label = await ask(request.agent.id, question, request.signal, timeout, expiresAt)
      if (!question.options?.some((option) => option.label === label)) {
        throw new UserQuestionError("Computer use request dismissed", "ASK_CANCELLED")
      }
      return { answers: [{ id: question.id, selected: [label] }] }
    })
    ctx.on("session/event", (session, event) => {
      if (event.type !== "tool/ptc-dispatch-start" && event.type !== "tool/ptc-dispatch") return
      const data = event.data
      if (data.name !== "cua") return
      const image = data.content?.find((part) => part.type === "image")?.attachment
      action?.(session.id, {
        id: data.subCallId,
        method: data.arguments.method,
        params: data.arguments.params,
        ...(image && { image: `${image.width}×${image.height} px · ${image.bytes} B` }),
        ...(data.isError && { error: data.content.find((part) => part.type === "text")?.text ?? data.error?.code }),
        state: event.type === "tool/ptc-dispatch-start" ? "running" : data.isError ? "error" : "completed",
      })
    })
    return {
      close,
      access: ctx.cuaAccess,
      cast: ctx.get("appCast"),
      display({ animations, preview }) {
        // A full Cordis fiber update would tear down the persistent CUA program.
        const paths = []
        for (const [key, preference, value] of [
          ["blockAnimations", ctx.cuaAnimationPreference, !animations],
          ["blockPreview", ctx.cuaPreviewPreference, !preview],
        ]) {
          if (preference.blocked.get() === value) continue
          updateVolatile(preference.blocked, createVolatile(value))
          paths.push([key])
        }
        if (paths.length) ctx.emit("loader/volatile-update", paths)
      },
      hold: (id, timeout) => ctx.userQuestions.holdTimeout(ctx.agents.get(id), timeout),
      async open(id, rootID) {
        const root = rootID && ctx.agents.get(rootID)
        const parent = root && contracts.get(root)
        if (rootID && !parent?.delegated) throw new Error("Computer use requires a live root session with delegation enabled")
        const meta = root ? { cwd: home, origin: "subagent", parentSession: root.id } : { cwd: home }
        const handle = await ctx.agents.create({ sessionId: id, meta })
        const agent = handle.agent
        if (root) roots.set(agent, root)
        const definition = parent ? { ...parent, guidance: parent.delegated, delegated: undefined } : await contract(ctx, agent, entry, systemInput, delegation).catch(async (error) => {
          await handle.dispose()
          throw error
        })
        if (!root) contracts.set(agent, definition)
        // DSH's app activity, animator and held-input cleanup observe these boundaries. The OpenCode
        // runner owns execution and may run many programs before it returns control to the user.
        const boundary = () => ctx.agents.turnBoundaryOf(agent.session)
        async function finish(outcome) {
          const current = boundary()
          if (current.openTurnStartSeq !== null) {
            const reason = outcome === "interrupted" ? { kind: "aborted", reason: { kind: "user" } }
              : outcome === "failed" ? { kind: "error", error: { code: "UNKNOWN", message: "OpenCode execution failed" } }
              : { kind: "completed" }
            agent.session.append("turn/end", { turn: current.lastTurn, reason })
          }
          if (outcome !== "succeeded") await ctx.cuaPrograms.releaseInputs(agent)
        }
        return {
          contract: definition,
          close: async () => {
            try {
              await finish("interrupted")
            } finally {
              await handle.dispose()
            }
          },
          finish,
          async reset() {
            try {
              if (ptc) await ctx.ptcRuntime.release(agent)
            } finally {
              await ctx.cuaPrograms.release(agent)
            }
          },
          release: () => ctx.cuaPrograms.releaseInputs(agent),
          async activity(signal) {
            const decision = await ctx.waterfall("agent/pre-step", { agent, signal, messages: [] }, async () => ({ kind: "enter", messages: [] }))
            const released = agent.inbox.nextStep.filter((message) => message.source.kind === "cua-inputs-released")
            for (const message of released) agent.inbox.remove(message.id)
            return [...decision.messages, ...released].flatMap((message) => message.content.filter((part) => part.type === "text").map((part) => part.text))
          },
          run(callID, input, signal, vision = true) {
            const current = boundary()
            if (current.openTurnStartSeq === null) agent.session.append("turn/start", { turn: current.lastTurn + 1 })
            if (vision) textOnly.delete(agent)
            else textOnly.add(agent)
            return run(ctx, agent, entry, callID, input, signal)
          },
        }
      },
    }
  } catch (error) {
    await close()
    throw error
  }
}

async function run(ctx, agent, name, id, input, signal) {
  signal.throwIfAborted()
  if ("sandbox_permissions" in input || "justification" in input) throw new Error("Sandbox escalation is unavailable")
  const programs = ctx.cuaPrograms
  let cleanup
  const cancel = () => {
    cleanup ??= programs.releaseInputs(agent)
    // Joined below, even if the program itself failed.
    void cleanup.catch(() => {})
  }
  signal.addEventListener("abort", cancel, { once: true })
  try {
    return await agent.runMaintenance(async (maintenance) => {
      const operation = AbortSignal.any([signal, maintenance])
      const batch = await ctx.agents.withInitiator(agent, () =>
        ctx.tools.execute({
          calls: [{ type: "tool-call", name, id, arguments: JSON.stringify(input) }],
          agent,
          signal: operation,
        }),
      )
      operation.throwIfAborted()
      const result = batch.results[0].result
      const content = []
      for (const block of [...result.content, ...batch.additionalContexts.flatMap((message) => message.content)]) {
        if (block.type === "text") content.push({ type: "text", text: block.text })
        if (block.type !== "image") continue
        const image = await ctx.attachments.readImageRequest(
          block.attachment,
          programs.screenshotRequestTarget(block.attachment),
          operation,
        )
        content.push({ type: "image", mime: image.mediaType, data: Buffer.from(image.data).toString("base64") })
      }
      const error = result.isError ? result.error.message : undefined
      return { content, error: error?.replace("use send_message to ask the root agent to approve", "report to the main task that it must approve") }
    })
  } catch (error) {
    cancel()
    throw error
  } finally {
    signal.removeEventListener("abort", cancel)
    await cleanup
  }
}
