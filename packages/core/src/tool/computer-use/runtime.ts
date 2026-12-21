export * as ComputerUseRuntime from "./runtime.js"

import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { Option, Schema } from "effect"

const Property = Schema.Struct({ type: Schema.String, description: Schema.String })
const Contract = Schema.Struct({
  description: Schema.String,
  guidance: Schema.String,
  delegated: Schema.optionalKey(Schema.String),
  parameters: Schema.Struct({
    type: Schema.Literal("object"),
    properties: Schema.Struct({ code: Property, description: Property, timeoutMs: Property }),
    required: Schema.Array(Schema.String),
  }),
})

const Question = Schema.Struct({
  id: Schema.Literals(["cua-first-use", "cua-app-access", "cua-system-input"]),
  question: Schema.String,
  detail: Schema.String,
  options: Schema.Array(Schema.Struct({ label: Schema.String })),
  intent: Schema.optionalKey(Schema.Struct({
    subject: Schema.optionalKey(Schema.Struct({ name: Schema.String, icon: Schema.optionalKey(Schema.String) })),
  })),
})
export const Ask = Schema.Struct({
  type: Schema.Literal("ask"), key: Schema.String, question: Question, timed: Schema.Boolean, expiresAt: Schema.optionalKey(Schema.Number),
})
export const Applications = Schema.Array(Schema.Struct({
  appId: Schema.String, appName: Schema.String, lastUsedAt: Schema.Number,
  icon: Schema.optionalKey(Schema.String),
  status: Schema.Literals(["running", "done", "inactive"]),
}))

const Size = { width: Schema.Number, height: Schema.Number }
const Point = { x: Schema.Number, y: Schema.Number }
export const Previews = Schema.Array(Schema.Struct({
  id: Schema.String,
  active: Schema.Boolean,
  status: Schema.Literals(["starting", "streaming", "failed"]),
  window: Schema.optionalKey(Schema.Struct({ ...Size, appName: Schema.String, title: Schema.String })),
  rx: Schema.optionalKey(Schema.String),
  failure: Schema.optionalKey(Schema.String),
  displayError: Schema.Boolean,
  pointer: Schema.optionalKey(Schema.Struct({
    rect: Schema.optionalKey(Schema.Struct({ ...Point, ...Size })),
    data: Schema.Struct({
      ...Point, startedAt: Schema.Number, reducedMotion: Schema.Boolean,
      fromX: Schema.Number, fromY: Schema.Number, toX: Schema.Number, toY: Schema.Number,
      travelMs: Schema.Number, dragMs: Schema.Number, clicks: Schema.Number, holdMs: Schema.Number,
    }),
  })),
}))

const Action = Schema.Struct({
  id: Schema.String,
  method: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  image: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
  params: Schema.Record(Schema.String, Schema.Json),
  state: Schema.Literals(["running", "completed", "error"]),
})

const Message = Schema.Union([
  Schema.Struct({ type: Schema.Literal("ready"), contract: Contract }),
  Schema.Struct({ type: Schema.Literal("fatal"), message: Schema.String }),
  Schema.Struct({ type: Schema.Literal("result"), id: Schema.String, data: Schema.Unknown }),
  Schema.Struct({ type: Schema.Literal("failure"), id: Schema.String, message: Schema.String }),
  Ask,
  Schema.Struct({ type: Schema.Literal("apps"), applications: Applications }),
  Schema.Struct({ type: Schema.Literal("previews"), windows: Previews }),
  Schema.Struct({ type: Schema.Literal("dismiss"), key: Schema.String }),
  Schema.Struct({ type: Schema.Literal("action"), owner: Schema.String, action: Action }),
])

export const Result = Schema.Struct({
  content: Schema.Array(
    Schema.Union([
      Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
      Schema.Struct({ type: Schema.Literal("image"), mime: Schema.String, data: Schema.String }),
    ]),
  ),
  error: Schema.optionalKey(Schema.String),
})

export type Ask = Extract<typeof Message.Type, { type: "ask" }>
export type Action = typeof Action.Type
export type Connection = Awaited<ReturnType<typeof connect>>

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Message))

export async function connect(options: {
  directory: string
  profile: string
  sessionID: string
  locale?: string
  animations: boolean
  preview?: boolean
  ptc?: boolean
  delegation?: boolean
  systemInput: boolean
  longEdge: number
  maxBytes: number
  ask: (question: Ask, signal: AbortSignal) => Promise<string | undefined>
  action: (owner: string, action: Action) => void
  apps: (applications: typeof Applications.Type) => void
  previews: (windows: typeof Previews.Type) => void
  closed: () => void
}) {
  const ready = Promise.withResolvers<typeof Contract.Type>()
  const pending = new Map<string, PromiseWithResolvers<unknown>>()
  const forms = new Map<string, AbortController>()
  const child = spawn(
    join(options.directory, "bin/node"),
    [
      join(options.directory, "main.mjs"), options.profile, options.sessionID, String(options.systemInput),
      String(options.animations), String(options.longEdge), String(options.maxBytes), options.locale ?? "en",
      String(options.preview === true), String(options.ptc === true), String(options.delegation === true),
    ],
    {
      cwd: options.directory,
      // Never forward provider credentials, user Node preload hooks or the service's environment.
      env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, LANG: process.env.LANG },
      stdio: ["pipe", "pipe", "ignore"],
    },
  )
  const closed = Promise.withResolvers<void>()
  const close = () => {
    if (!child.stdin.writableEnded) child.stdin.end()
    return closed.promise
  }
  const fail = (error: Error) => {
    ready.reject(error)
    for (const call of pending.values()) call.reject(error)
    for (const controller of forms.values()) controller.abort()
    forms.clear()
    void close()
  }
  child.on("error", fail)
  child.stdin.on("error", fail)
  child.once("close", () => {
    fail(new Error("Computer use stopped. Variables and handles were lost. Check the target before retrying any input."))
    options.closed()
    closed.resolve()
  })
  const send = (message: object) => {
    if (child.stdin.writable) child.stdin.write(JSON.stringify(message) + "\n")
  }
  const lines = createInterface({ input: child.stdout })
  lines.on("line", (line) => {
    const decoded = decode(line)
    if (Option.isNone(decoded)) return fail(new Error("Unexpected computer use runtime response"))
    const event = decoded.value
    switch (event.type) {
      case "ready": return ready.resolve(event.contract)
      case "fatal": return fail(new Error(event.message))
      case "result": return pending.get(event.id)?.resolve(event.data)
      case "failure": return pending.get(event.id)?.reject(new Error(event.message))
      case "action": return options.action(event.owner, event.action)
      case "apps": return options.apps(event.applications)
      case "previews": return options.previews(event.windows)
      case "dismiss":
        forms.get(event.key)?.abort()
        forms.delete(event.key)
        return
      case "ask": {
        const controller = new AbortController()
        forms.set(event.key, controller)
        void options.ask(event, controller.signal).catch(() => undefined).then((label) => {
          if (!controller.signal.aborted) send({ method: "answer", key: event.key, label })
        })
      }
    }
  })
  const timer = setTimeout(() => fail(new Error("Computer use runtime startup timed out")), 30_000)
  const contract = await ready.promise.finally(() => clearTimeout(timer))
  return {
    contract,
    close,
    async request<S extends Schema.ConstraintDecoder<unknown>>(method: string, input: object, schema: S, signal?: AbortSignal) {
      signal?.throwIfAborted()
      if (!child.stdin.writable) throw new Error("Computer use is disconnected")
      const id = randomUUID()
      const call = Promise.withResolvers<unknown>()
      pending.set(id, call)
      const cancel = () => send({ method: "cancel", id })
      signal?.addEventListener("abort", cancel, { once: true })
      try {
        send({ ...input, id, method })
        return Schema.decodeUnknownSync(schema)(await call.promise)
      } finally {
        pending.delete(id)
        signal?.removeEventListener("abort", cancel)
      }
    },
  }
}
