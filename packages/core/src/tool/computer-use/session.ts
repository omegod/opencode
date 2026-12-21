export * as ComputerUseSession from "./session.js"

import type { Session } from "@opencode/schema/session"
import { makeLocationNode } from "@opencode/util/effect/app-node"
import { Context, Effect, Layer, Schema } from "effect"
import { Instructions } from "../../instructions/index.js"
import { Job } from "../../job.js"

export const name = "cua_run_code"
export const rpcID = "experimental.computer-use"
export const Desktop = Context.Reference<boolean>("@opencode/ComputerUseDesktop", { defaultValue: () => false })
export const Options = Schema.Struct({ directory: Schema.String, desktop: Schema.Redacted(Schema.String) })

type Connection = { guidance: string; delegated?: string }

function make(options: typeof Options.Type | undefined, jobs: Job.Interface) {
  const connections = new Map<Session.ID, Connection>()
  const resolve = Effect.fnUntraced(function* (sessionID: Session.ID) {
    if (!connections.size) return
    const direct = connections.get(sessionID)
    if (direct) return { root: sessionID, guidance: direct.guidance }
    if (!connections.values().some((entry) => entry.delegated)) return
    // A parent ID alone also describes a stored conversation. Only live,
    // managed subagent jobs are allowed to inherit an attached desktop.
    const jobsByChild = new Map<Session.ID, Session.ID>()
    for (const job of yield* jobs.runningBackground) {
      if (job.kind === "subagent") jobsByChild.set(job.childSessionID, job.parentSessionID)
    }
    let id = sessionID
    while (jobsByChild.has(id)) {
      const root = jobsByChild.get(id)
      if (!root) return
      jobsByChild.delete(id)
      const entry = connections.get(root)
      if (entry?.delegated) return { root, guidance: entry.delegated }
      id = root
    }
  })
  return { options, connections, resolve }
}

export class Service extends Context.Service<Service, ReturnType<typeof make>>()("@opencode/ComputerUseSession") {}

export const configured = (options?: typeof Options.Type) => makeLocationNode({
  service: Service,
  layer: Layer.effect(Service, Effect.map(Job.Service, (jobs) => make(options, jobs))),
  deps: [Job.node],
})
export const node = configured()

export function instructions(guidance: string | undefined) {
  return Instructions.make<string>({
    key: Instructions.Key.make("core/computer-use"),
    codec: Schema.toCodecJson(Schema.String),
    read: Effect.succeed(guidance ?? Instructions.removed),
    render: {
      initial: (current) => current,
      changed: (_, current) => `Computer use settings changed. Previous variables and handles are no longer valid.\n${current}`,
      removed: () => "Computer use is disconnected. Its tools, instructions, variables and handles are no longer available.",
    },
  })
}
