import { randomInt } from "node:crypto"
import { createRequire } from "node:module"
import { createBudget, createReceiver } from "@deepseek-ai/libreoffice-kit/frame-forwarding"

const sendFrame = createRequire(import.meta.url)("./bin/surface.node")

// App Cast owns the captures, including filtering, idle expiry, companion startup
// and teardown. Only the producer sees tx. Rune mounts up to three receive IDs.
export function frameBridge(onFailure) {
  const budget = createBudget(96 * 1024 * 1024)
  const channels = new Map()
  function apply(channel) {
    if (!channel.connection || channel.phase === "failed") return
    const version = ++channel.version
    const edge = channel.view?.pixels ?? 0
    try {
      channel.receiver.send(channel.connection, JSON.stringify({
        type: "viewport", requestId: String(version),
        viewport: { version, visible: !!edge, width: edge, height: edge, deviceScaleFactor: channel.view?.scale ?? 1 },
      }))
    } catch {
      fail(channel)
    }
  }
  function fail(channel) {
    if (channel.phase === "failed" || !channels.has(channel.rx)) return
    channel.phase = "failed"
    onFailure(channel.rx)
  }
  return {
    capabilities: () => ({ supported: true }),
    channel() {
      const rx = String(randomInt(1, 2 ** 48 - 1))
      const channel = { rx, phase: "waiting", version: 0 }
      const receiver = createReceiver({
        maxFrames: 3, maxBytes: 32 * 1024 * 1024, budget,
        displayAdapter: null, readbackTimeoutMs: 10000, framePolicy: "latest",
      }, (event) => {
        if (event.type === "frame") {
          try {
            if (channel.phase !== "visible" || !channels.has(rx)) return
            if (!sendFrame(channel.view.service, Number(rx), event.deliveryId, event.handle)) fail(channel)
          } finally {
            receiver.release(event.deliveryId)
          }
          return
        }
        if (!channels.has(rx)) return
        if (event.type === "connected") {
          channel.connection = event.connectionId
          if (channel.view) apply(channel)
        }
        if (event.type === "failed" || event.type === "drain-blocked") fail(channel)
        if (event.type === "message") {
          const message = JSON.parse(event.text)
          if (message.type === "viewport-rejected" && message.version === channel.version) fail(channel)
        }
      })
      channel.receiver = receiver
      channels.set(rx, channel)
      return { rx, tx: receiver.tx }
    },
    mount(service, scale, views) {
      for (const channel of channels.values()) {
        const view = views.find((v) => v.rx === channel.rx)
        if (!view && !channel.view) continue
        const pixels = view ? Math.min(1440, Math.ceil(Math.max(1, view.edge) * scale)) : 0
        if (channel.phase !== "failed" && channel.view?.pixels === pixels && channel.view.service === service) continue
        channel.view = view ? { service, pixels, scale } : undefined
        channel.phase = view ? "visible" : "hidden"
        apply(channel)
      }
    },
    async close(rx) {
      const channel = channels.get(rx)
      channels.delete(rx)
      await channel?.receiver.close()
    },
  }
}
