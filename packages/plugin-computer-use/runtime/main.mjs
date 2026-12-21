import { randomUUID } from "node:crypto"
import { createInterface } from "node:readline"
import { openHost } from "./host.mjs"
import { presentation } from "./actions.mjs"
import { frameBridge } from "./frames.mjs"

// One private pipe per attached desktop session. A program can only reach DSH's nested cua binding.
const [profile, sessionID, systemInput, animations, longEdge, maxBytes, locale = "en", preview, ptc, delegation] = process.argv.slice(2)
const present = presentation(locale)
const lifetime = new AbortController()
const calls = new Map()
const questions = new Map()
const send = (event) => process.stdout.write(JSON.stringify(event) + "\n")

async function ask(owner, question, signal, timeout, expiresAt) {
  if (owner !== sessionID) return
  signal.throwIfAborted()
  const key = randomUUID()
  const answer = Promise.withResolvers()
  questions.set(key, { answer, timeout })
  const cancel = () => answer.reject(signal.reason)
  signal.addEventListener("abort", cancel, { once: true })
  try {
    send({ type: "ask", key, question, timed: !!timeout, expiresAt })
    return await answer.promise
  } finally {
    signal.removeEventListener("abort", cancel)
    questions.delete(key)
    send({ type: "dismiss", key })
  }
}

async function serve() {
  const lines = createInterface({ input: process.stdin })
  const close = () => lifetime.abort()
  lines.once("close", close)
  process.once("SIGTERM", close)
  process.once("SIGINT", close)
  process.stdout.on("error", close)
  let windows = []
  const failed = new Set()
  const publish = () => send({ type: "previews", windows: windows.map(({ id, active, status, window, media, overlays, failure }) => ({
    id, active, status, window, rx: media?.rx, failure: failure?.code,
    displayError: failed.has(media?.rx), pointer: overlays?.find((item) => item.key === "cua-pointer"),
  })) })
  const frames = frameBridge((rx) => {
    failed.add(rx)
    publish()
  })
  const host = await openHost({
    profile,
    ptc: ptc === "true" ? { executionMode: "persistent-in-memory" } : undefined,
    delegation: delegation === "true",
    frames, preview: preview === "true",
    screenshotTarget: { longEdge: Number(longEdge), maxBytes: Number(maxBytes) },
    systemInput: systemInput === "true",
    animations: animations !== "false",
    ask,
    action: (owner, action) => send({ type: "action", owner, action: present(action) }),
  })
  try {
    const agent = await host.open(sessionID)
    const children = new Map()
    const icons = new Map()
    const watch = async () => {
      for await (const applications of host.access.sessionApps(sessionID, lifetime.signal)) {
        const rows = [...applications].sort((a, b) => b.lastUsedAt - a.lastUsedAt)
        const publish = () => send({ type: "apps", applications: rows.map((app) => ({ ...app, icon: icons.get(app.appId) })) })
        publish()
        for (const app of rows) {
          if (icons.has(app.appId)) continue
          const icon = await host.access.sessionAppIcon(sessionID, app.appId).catch(() => null)
          icons.set(app.appId, icon ?? undefined)
          if (icon) publish()
        }
      }
    }
    const casts = async () => {
      if (!host.cast) return
      for await (const states of host.cast.events(sessionID, lifetime.signal)) {
        windows = states
        for (const rx of failed) if (!windows.some((w) => w.media?.rx === rx)) failed.delete(rx)
        publish()
      }
    }
    const watching = Promise.all([watch(), casts()]).catch(close)
    async function execute(request, signal) {
      const owner = request.owner ?? sessionID
      if (owner !== sessionID) {
        if (request.method === "run" && !children.has(owner)) children.set(owner, host.open(owner, sessionID))
        const child = await children.get(owner)
        if (request.method === "activity") return child?.activity(signal) ?? []
        if (request.method === "finish") {
          children.delete(owner)
          if (!child) return
          try {
            await child.finish(request.outcome)
          } finally {
            await child.close()
          }
          return
        }
        if (child && request.method === "run") return child.run(request.id, request.input, signal, request.vision)
        throw new Error("Unsupported delegated computer use request")
      }
      switch (request.method) {
        case "run": return agent.run(request.id, request.input, signal, request.vision)
        case "activity": return agent.activity(signal)
        case "finish": return agent.finish(request.outcome)
        case "release": return agent.release()
        case "reset": return agent.reset()
        case "display": return host.display(request)
        case "preview": {
          if (request.kind === "mount") {
            const views = request.views.filter((view) => windows.some((w) => w.media?.rx === view.rx))
            const retrying = failed.size > 0
            for (const view of views) failed.delete(view.rx)
            frames.mount(request.service, request.scale, views)
            if (retrying) publish()
            return true
          }
          if (request.kind === "dismiss") await host.cast.dismiss(request.cast)
          if (request.kind === "retry") host.cast.retry(request.cast)
          return true
        }
        case "status": {
          const state = await host.access.applications()
          const icons = await host.access.applicationIcons().catch(() => ({}))
          const app = ({ id, name, iconPath, executablePath }) => ({ id, name, executablePath, icon: icons[iconPath ?? executablePath] })
          return { ...await host.access.systemStatus(), allowedApps: state.allowedApps.map(app), blockedApps: state.blockedApps.map(app) }
        }
        case "permission": return host.access.requestPermission(request.permission, request.locale)
        case "openSettings": return host.access.openSettings(request.permission, request.locale)
        case "revoke": return host.access.revoke(request.appID)
        case "retry": return host.access.retryApproval(request.appID)
        default: throw new Error("Unsupported computer use request")
      }
    }
    lines.on("line", (line) => {
      const request = JSON.parse(line)
      if (request.method === "cancel") return calls.get(request.id)?.abort()
      if (request.method === "answer") return questions.get(request.key)?.answer.resolve(request.label)
      if (request.method === "hold") {
        const timeout = questions.get(request.key)?.timeout
        send({ type: "result", id: request.id, data: !!timeout && host.hold(sessionID, timeout) })
        return
      }
      if (lifetime.signal.aborted) return
      const controller = new AbortController()
      calls.set(request.id, controller)
      void execute(request, AbortSignal.any([lifetime.signal, controller.signal])).then(
        (data) => send({ type: "result", id: request.id, data: data ?? null }),
        (error) => send({ type: "failure", id: request.id, message: String(error) }),
      ).finally(() => calls.delete(request.id))
    })
    send({ type: "ready", contract: agent.contract })
    if (!lifetime.signal.aborted) await new Promise((resolve) => lifetime.signal.addEventListener("abort", resolve, { once: true }))
    await watching
    await Promise.allSettled([...children.values()].map(async (child) => (await child).close()))
    await agent.close()
  } finally {
    lines.close()
    process.stdin.pause()
    await host.close()
  }
}

await serve().catch((error) => {
  send({ type: "fatal", message: String(error) })
  process.exitCode = 1
})
