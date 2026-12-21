export * as ComputerUseTool from "./computer-use.js"

import { ToolFailure } from "@opencode/ai/effect"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { RpcRegistration } from "@opencode/plugin/effect/rpc"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import { Rpc } from "@opencode/schema/rpc"
import { Session } from "@opencode/schema/session"
import type { Tool } from "@opencode/schema/tool"
import { Global } from "@opencode/util/global"
import { Effect, Schema, Semaphore, Stream } from "effect"
import { isAbsolute, join } from "node:path"
import { App } from "../../app.js"
import { Environment } from "../../environment/index.js"
import { Flag } from "../../flag.js"
import { Image } from "../../image.js"
import { Permission } from "../../permission.js"
import { OptimizePlugin } from "../../plugin/optimize.js"
import { SessionStore } from "../../session/store.js"
import { ComputerUseRuntime } from "../computer-use/runtime.js"
import { ComputerUseSession } from "../computer-use/session.js"

const name = ComputerUseSession.name
const Input = Schema.Struct({ code: Schema.String, description: Schema.String, timeoutMs: Schema.optionalKey(Schema.Number) })
const Application = Schema.Struct({ id: Schema.String, name: Schema.String, executablePath: Schema.optionalKey(Schema.String), icon: Schema.optionalKey(Schema.String) })
const Status = Schema.Struct({
  accessibility: Schema.Boolean,
  screenRecording: Schema.Boolean,
  launchApplication: Schema.optionalKey(Schema.Struct({ name: Schema.String, path: Schema.String, icon: Schema.optionalKey(Schema.String) })),
  allowedApps: Schema.Array(Application),
  blockedApps: Schema.Array(Application),
})
const Target = Schema.Struct({ sessionID: Session.ID, connectionID: Schema.String })
const Pending = Schema.Struct({ requests: Schema.Array(ComputerUseRuntime.Ask), apps: ComputerUseRuntime.Applications, previews: ComputerUseRuntime.Previews })
const Connect = Schema.Struct({
  ...Target.fields,
  systemInput: Schema.Boolean,
  animations: Schema.Boolean,
  preview: Schema.optionalKey(Schema.Boolean),
  ptc: Schema.optionalKey(Schema.Boolean),
  delegation: Schema.optionalKey(Schema.Boolean),
  locale: Schema.optionalKey(Schema.String),
})
const errors = { unavailable: Schema.Struct({}) }
export const Definition = Rpc.define({
  id: ComputerUseSession.rpcID,
  methods: {
    connect: { input: Connect, output: Status, errors },
    disconnect: { input: Target, output: Schema.Void },
    renew: { input: Target, output: Schema.NullOr(Pending) },
    hold: { input: Schema.Struct({ ...Target.fields, key: Schema.String }), output: Schema.Boolean },
    answer: { input: Schema.Struct({ ...Target.fields, key: Schema.String, label: Schema.String }), output: Schema.Boolean },
    preview: {
      input: Schema.Union([
        Schema.Struct({ ...Target.fields, kind: Schema.Literals(["retry", "dismiss"]), cast: Schema.String }),
        Schema.Struct({
          ...Target.fields, kind: Schema.Literal("mount"), service: Schema.String, scale: Schema.Number,
          views: Schema.Array(Schema.Struct({ rx: Schema.String, edge: Schema.Number })),
        }),
      ]),
      output: Schema.Boolean,
    },
    settings: {
      input: Schema.Union([
        Schema.Struct({ ...Target.fields, method: Schema.Literal("status") }),
        Schema.Struct({ ...Target.fields, method: Schema.Literal("display"), animations: Schema.Boolean, preview: Schema.Boolean }),
        Schema.Struct({ ...Target.fields, method: Schema.Literals(["revoke", "retry"]), appID: Schema.String }),
        Schema.Struct({ ...Target.fields, method: Schema.Literals(["permission", "openSettings"]), permission: Schema.Literals(["screenRecording", "accessibility"]), locale: Schema.String }),
      ]),
      output: Status,
      errors,
    },
  },
  events: { changed: { schema: Schema.Struct({ sessionID: Session.ID }) } },
})

type Attachment = {
  connectionID: string
  worker: ComputerUseRuntime.Connection
  pending: Map<string, { request: ComputerUseRuntime.Ask; answer: (label?: string) => void }>
  apps: typeof ComputerUseRuntime.Applications.Type
  previews: typeof ComputerUseRuntime.Previews.Type
  expires: ReturnType<typeof setTimeout>
  lock: Semaphore.Semaphore
  sessions: Map<Session.ID, { vision: boolean }>
  invocation?: Tool.Context
  actions: Map<string, ComputerUseRuntime.Action>
  limits: Readonly<Image.Limits>
}

export const Plugin = {
  id: "opencode.tool.computer-use",
  effect: Effect.fn("ComputerUse.Plugin")(function* (ctx: Context) {
    const computer = yield* ComputerUseSession.Service
    const directory = computer.options?.directory
    if (!directory || !isAbsolute(directory) || process.platform !== "darwin" || process.arch !== "arm64") return
    const app = yield* App.Service
    const environment = yield* Environment.Service
    if (app.name !== "desktop" || environment.id !== Environment.localID || ctx.location.workspaceID) return
    if (!(yield* Flag.enabled("computer_use"))) return
    const runtime = yield* Effect.context<never>()
    const fork = Effect.runForkWith(runtime)
    const permission = yield* Permission.Service
    const store = yield* SessionStore.Service
    const global = yield* Global.Service
    const image = yield* Image.Service
    const connected = new Map<Session.ID, Attachment>()
    const resolve = Effect.fnUntraced(function* (sessionID: Session.ID) {
      const connection = yield* computer.resolve(sessionID)
      return connection && connected.get(connection.root)
    })
    const changes = yield* Semaphore.make(1)
    const lookup = (input: typeof Target.Type) => Effect.gen(function* () {
      if (!(yield* ComputerUseSession.Desktop)) return
      const entry = connected.get(input.sessionID)
      if (entry?.connectionID === input.connectionID) return entry
    })

    const close = async (id: Session.ID) => {
      const entry = connected.get(id)
      if (!entry) return
      connected.delete(id)
      computer.connections.delete(id)
      clearTimeout(entry.expires)
      await entry.worker.close()
    }
    yield* Effect.addFinalizer(() => Effect.promise(() => Promise.all(Array.from(connected.keys(), close))))

    const attach = async (input: typeof Connect.Type, signal: AbortSignal, notify: () => void) => {
      const sessionID = input.sessionID
      await close(sessionID)
      const limits = image.limits()
      const pending: Attachment["pending"] = new Map()
      const worker = await ComputerUseRuntime.connect({
        ...input,
        directory,
        profile: join(global.data, "computer-use"),
        longEdge: Math.min(limits.maxWidth, limits.maxHeight, 16_384),
        maxBytes: Math.max(1024, Math.min(Math.floor(limits.maxBase64Bytes / 4) * 3, 2 * 1024 * 1024)),
        // Generic form replies can originate in Code Mode. Only the attached Rune window may answer.
        ask: async (request, signal) => {
          if (connected.get(sessionID)?.invocation?.sessionID !== sessionID) return
          const answer = Promise.withResolvers<string | undefined>()
          const cancel = () => answer.resolve(undefined)
          signal.addEventListener("abort", cancel, { once: true })
          pending.set(request.key, { request, answer: answer.resolve })
          notify()
          try {
            return await answer.promise
          } finally {
            signal.removeEventListener("abort", cancel)
            pending.delete(request.key)
            notify()
          }
        },
        apps: (apps) => {
          const entry = connected.get(sessionID)
          if (entry?.pending !== pending) return
          entry.apps = apps
          notify()
        },
        previews: (windows) => {
          const entry = connected.get(sessionID)
          if (entry?.pending !== pending) return
          entry.previews = windows
          notify()
        },
        action: (owner, action) => {
          const entry = connected.get(sessionID)
          if (entry?.pending !== pending || entry.invocation?.sessionID !== owner) return
          entry.actions.set(action.id, action)
          fork(entry.invocation.progress({ actions: Array.from(entry.actions.values()) }))
        },
        closed: () => {
          const entry = connected.get(sessionID)
          if (entry?.pending !== pending) return
          clearTimeout(entry.expires)
          connected.delete(sessionID)
          computer.connections.delete(sessionID)
          notify()
        },
      })
      try {
        const status = await worker.request("status", {}, Status, signal)
        signal.throwIfAborted()
        connected.set(sessionID, {
          connectionID: input.connectionID, worker, limits, pending, apps: [], previews: [], lock: Semaphore.makeUnsafe(1), sessions: new Map(), actions: new Map(),
          expires: setTimeout(() => void close(sessionID), 60_000),
        })
        computer.connections.set(sessionID, worker.contract)
        return status
      } catch (error) {
        await worker.close()
        throw error
      }
    }

    const rpc: RpcRegistration<typeof Definition> = yield* ctx.rpc.register(Definition, {
      connect: (input, call) => changes.withPermit(Effect.gen(function* () {
        if (!(yield* ComputerUseSession.Desktop)) return yield* Effect.fail(call.error("unavailable", "Connect from the local desktop that started the service.", {}))
        const session = yield* store.get(input.sessionID)
        if (!session || session.parentID || session.time.archived || session.location.workspaceID || session.location.directory !== ctx.location.directory)
          return yield* Effect.fail(call.error("unavailable", "Open a local top-level session first.", {}))
        const notify = () => { fork(rpc.events.emit("changed", { sessionID: input.sessionID }).pipe(Effect.ignore)) }
        return yield* Effect.tryPromise({ try: (signal) => attach(input, signal, notify), catch: (error) => call.error("unavailable", String(error), {}) })
      })),
      disconnect: (input) => changes.withPermit(Effect.gen(function* () {
        if (yield* lookup(input)) yield* Effect.promise(() => close(input.sessionID))
      })),
      renew: (input) => Effect.gen(function* () {
        const entry = yield* lookup(input)
        if (!entry) return null
        entry.expires.refresh()
        return { requests: Array.from(entry.pending.values(), (p) => p.request), apps: entry.apps, previews: entry.previews }
      }),
      preview: (input) => Effect.gen(function* () {
        const entry = yield* lookup(input)
        if (!entry) return false
        return yield* Effect.tryPromise((signal) => entry.worker.request("preview", input, Schema.Boolean, signal))
          .pipe(Effect.orElseSucceed(() => false))
      }),
      hold: (input) => Effect.gen(function* () {
        const entry = yield* lookup(input)
        const item = entry?.pending.get(input.key)
        if (!entry || !item) return false
        const held = yield* Effect.tryPromise((signal) => entry.worker.request("hold", { key: input.key }, Schema.Boolean, signal))
          .pipe(Effect.orElseSucceed(() => false))
        if (!held) return false
        item.request = { ...item.request, timed: false }
        return true
      }),
      answer: (input) => Effect.gen(function* () {
        const entry = yield* lookup(input)
        const item = entry?.pending.get(input.key)
        if (!item || !item.request.question.options.some((opt) => opt.label === input.label)) return false
        item.answer(input.label)
        return true
      }),
      settings: (input, call) => Effect.gen(function* () {
        const entry = yield* lookup(input)
        if (!entry) return yield* Effect.fail(call.error("unavailable", "Computer use is disconnected", {}))
        return yield* Effect.tryPromise({
          try: async (signal) => {
            if (input.method !== "status") await entry.worker.request(input.method, input, Schema.Unknown, signal)
            return entry.worker.request("status", {}, Status, signal)
          },
          catch: (error) => call.error("unavailable", String(error), {}),
        })
      }),
    }).pipe(Effect.orDie)

    const hide = (event: SessionHooks["context"]) => Effect.sync(() => { delete event.tools[name] })
    yield* ctx.session.hook("compaction", hide)
    yield* ctx.session.hook("generate", hide)
    yield* ctx.session.hook("context", (event) => Effect.gen(function* () {
      const entry = yield* resolve(event.sessionID)
      const tool = event.tools[name]
      if (!entry || !tool) return yield* hide(event)
      const model = yield* OptimizePlugin.resolveModel(ctx, event).pipe(Effect.orElseSucceed(() => undefined))
      entry.sessions.set(event.sessionID, {
        vision: entry.limits.maxBase64Bytes >= 1368 && (model?.capabilities.input.some((type) => type === "image" || type.startsWith("image/")) ?? false),
      })
      const contract = entry.worker.contract
      tool.description = contract.description
      tool.input = structuredClone(contract.parameters)
    }))
    yield* ctx.session.hook("experimental.step", (event) => Effect.gen(function* () {
      const entry = yield* resolve(event.sessionID)
      if (!entry) return
      const notices = yield* Effect.tryPromise((signal) => entry.worker.request("activity", { owner: event.sessionID }, Schema.Array(Schema.String), signal))
        .pipe(Effect.orElseSucceed(() => ["Computer use activity is unavailable. Recheck the window before acting."]))
      for (const text of notices) event.messages.push({ text })
    }))
    const finish = (id: Session.ID, outcome: string) => {
      const entry = connected.get(id) ?? connected.values().find((candidate) => candidate.sessions.has(id))
      if (!entry) return Effect.void
      entry.sessions.delete(id)
      // A follow-up can reuse a child ID immediately after Job.cancel. Finish
      // disposing the old DSH agent before admitting another program with it.
      const release = Effect.tryPromise(() => entry.worker.request("finish", { owner: id, outcome }, Schema.Null))
      return entry.lock.withPermit(release).pipe(
        Effect.catch(() => Effect.promise(() => entry.worker.close())),
      )
    }
    yield* ctx.event.subscribe({ types: [
      "session.deleted", "session.archived", "session.moved", "experimental.job.updated",
      "session.execution.interrupted", "session.execution.failed", "session.execution.succeeded",
    ] }).pipe(
      Stream.runForEach((event) => {
        // Job cancellation can precede the execution's terminal event. The first
        // event releases the child and removes it from the attached sessions.
        if (event.type === "experimental.job.updated") {
          const job = event.data.info
          if (job.kind !== "subagent" || job.status === "running") return Effect.void
          return finish(job.childSessionID, job.status === "completed" ? "succeeded" : job.status === "error" ? "failed" : "interrupted")
        }
        const id = event.data.sessionID
        if (event.type.startsWith("session.execution.")) return finish(id, event.type.slice("session.execution.".length))
        return connected.has(id) ? Effect.promise(() => close(id)) : finish(id, "interrupted")
      }),
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* ctx.tool.transform((editor) => editor.add({
      name,
      description: "Run a TypeScript program to observe and operate desktop applications.",
      options: { codemode: false },
      input: Input,
      output: Schema.Struct({ actions: Schema.Int }),
      execute: (input, context) => Effect.gen(function* () {
        const entry = yield* resolve(context.sessionID)
        if (!entry || context.automation || context.codemode) return yield* new ToolFailure({ message: "Computer use requires an attached desktop session." })
        yield* permission.assert({ action: name, resources: ["*"], ...Permission.invocation(context) }).pipe(
          Effect.mapError((error) => new ToolFailure({ message: "Computer use denied", error })),
        )
        return yield* entry.lock.withPermit(Effect.gen(function* () {
          if ((yield* resolve(context.sessionID)) !== entry || entry.limits !== image.limits())
            return yield* new ToolFailure({ message: "Computer use settings changed. Reconnect and observe the window again." })
          const session = entry.sessions.get(context.sessionID) ?? { vision: false }
          entry.sessions.set(context.sessionID, session)
          entry.invocation = context
          entry.actions.clear()
          const result = yield* Effect.tryPromise({
            try: (signal) => entry.worker.request("run", { owner: context.sessionID, input, vision: session.vision }, ComputerUseRuntime.Result, signal),
            catch: (error) => new ToolFailure({ message: String(error), error }),
          }).pipe(Effect.ensuring(Effect.sync(() => { delete entry.invocation })))
          const metadata = { actions: Array.from(entry.actions.values()) }
          if (result.error) return yield* new ToolFailure({ message: result.error, metadata })
          return {
            output: { actions: metadata.actions.length }, metadata,
            content: result.content.map((part) => part.type === "text" ? part : { type: "file" as const, mime: part.mime, uri: `data:${part.mime};base64,${part.data}` }),
          }
        }))
      }),
    })).pipe(Effect.orDie)
  }),
}
