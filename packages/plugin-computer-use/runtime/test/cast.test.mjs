import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createConnection } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createInterface } from "node:readline"
import { test } from "node:test"
import { createProducer } from "@deepseek-ai/libreoffice-kit/frame-forwarding"
import { frameBridge } from "../frames.mjs"
import { openHost } from "../host.mjs"
import { Config, inject, apply } from "./upstream/provider.mjs"

test("App Cast companion handshake, permission retry, viewport, resize, preference and dismissal", async (t) => {
  const profile = await mkdtemp(join(tmpdir(), "opencode-cua-cast-"))
  const failures = []
  const frames = frameBridge((rx) => failures.push(rx))
  const starts = []
  const stops = []
  const producers = new Map()
  const viewport = Promise.withResolvers()
  const shutdown = Promise.withResolvers()
  let resize
  // Act as the macOS companion over the SDK's real socket; it never captures a desktop.
  async function startCompanion(kind, path, signal) {
    assert.equal(kind, "app-cast")
    const socket = createConnection(path)
    const send = (event) => socket.write(JSON.stringify(event) + "\n")
    signal.addEventListener("abort", () => socket.destroy(), { once: true })
    await once(socket, "connect")
    const input = createInterface({ input: socket })
    send({ event: "ready", protocol: 1 })
    input.on("line", (line) => {
      const { id, op, cast, tx, windowId, frameRate, minWindowSize } = JSON.parse(line)
      const reply = (result) => send({ id, ok: true, result })
      if (op === "resolveWindow") {
        assert.equal(minWindowSize, 80)
        return reply({ windowId })
      }
      if (op === "stop") {
        stops.push(cast)
        const producer = producers.get(cast)
        producers.delete(cast)
        return void Promise.resolve(producer?.close()).then(() => {
          reply({})
          if (stops.length === 2) shutdown.resolve()
        })
      }
      assert.equal(op, "start")
      assert.equal(frameRate, 15)
      starts.push(cast)
      if (starts.length === 1) return send({ id, ok: false, error: { code: "permission-denied", message: "screen recording" } })
      const producer = createProducer({ tx, operationTimeoutMs: 3000, maxPendingOperations: 4 }, (event) => {
        if (event.type === "message") viewport.resolve(JSON.parse(event.text).viewport)
      })
      producers.set(cast, producer)
      resize = () => send({ event: "resized", cast, width: 900, height: 600 })
      void producer.ready.then(() => reply({ title: "Fixture", width: 320, height: 200 }))
    })
  }
  const host = await openHost({
    profile, frames,
    settings: { allowedApps: [{ id: "a".repeat(64), name: "Fixture", executablePath: "/fixture/app" }] },
    provider: { Config, inject, apply(ctx, config) {
      ctx.provide("cuaCompanionLauncher", { startCompanion })
      apply(ctx, config)
    } },
  })
  const agent = await host.open("root")
  const stream = host.cast.events("root", t.signal)
  t.after(async () => {
    await stream.return()
    await agent.close()
    await host.close()
    await Promise.all([...producers.values()].map((producer) => producer.close()))
    await rm(profile, { recursive: true, force: true })
  })
  async function next(predicate) {
    for (;;) {
      const row = await stream.next()
      assert.equal(row.done, false)
      if (predicate(row.value[0])) return row.value[0]
    }
  }
  assert.deepEqual((await stream.next()).value, [])
  async function read(id, prefix = "") {
    const result = await agent.run(id, { description: "Read window", code: `${prefix}await win.getAccessibilityTree()` }, t.signal)
    assert.equal(result.error, undefined)
  }
  await read("read", `var app = await cua.getApp('test.fixture'); var win = await app.getWindow('7');`)
  const failed = await next((w) => w?.status === "failed")
  assert.equal(failed.failure.code, "screen-recording-required")
  assert.equal(failed.media, undefined)
  host.cast.retry(failed.id)
  const live = await next((w) => w?.status === "streaming")
  assert.deepEqual(live.window, { appName: "Fixture", title: "Fixture", width: 320, height: 200 })
  assert.deepEqual(Object.keys(live.media), ["rx"])
  frames.mount("fixture", 2, [{ rx: live.media.rx, edge: 360 }])
  assert.deepEqual(await viewport.promise, { version: 1, width: 720, height: 720, visible: true, deviceScaleFactor: 2 })
  resize()
  assert.equal((await next((w) => w?.window?.width === 900)).window.height, 600)
  host.display({ animations: true, preview: false })
  await next((w) => !w)
  await shutdown.promise
  await read("hidden")
  host.display({ animations: true, preview: true })
  await read("visible")
  const reopened = await next((w) => w?.status === "streaming")
  assert.notEqual(reopened.media.rx, live.media.rx)
  await host.cast.dismiss(reopened.id)
  await next((w) => !w)
  await read("dismissed")
  await stream.return()
  assert.deepEqual(failures, [])
  assert.deepEqual(starts, [failed.id, live.id, reopened.id])
  assert.deepEqual(stops, starts)
  assert.equal(producers.size, 0)
})
