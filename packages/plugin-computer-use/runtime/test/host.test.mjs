import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { installCua } from "@deepseek-ai/dsh-cua"
import { GUIDANCE } from "@deepseek-ai/dsh-cua-macos"
import { presentation } from "../actions.mjs"
import { openHost } from "../host.mjs"
import { createNativeFixture } from "./upstream/native-channel.mjs"
import { Config, inject, installFixture } from "./upstream/provider.mjs"

async function setup(t, settings = {}, ask = () => assert.fail("unexpected authorization"), systemInput = false, options = {}) {
  const profile = await mkdtemp(join(tmpdir(), "opencode-cua-test-"))
  t.after(() => rm(profile, { recursive: true, force: true }))
  const native = createNativeFixture()
  const events = []
  const host = await openHost({
    profile,
    ...options,
    settings,
    systemInput,
    provider: { Config, inject, apply(ctx, config) {
      if (!systemInput) return installFixture(ctx, config, native)
      // The upstream replay backend omits the optional system route. Keep its byte stream isolated.
      installCua(ctx, config, {
        helperPath: process.execPath, createChannel: native.createChannel, heldInputState: true,
        getGuidance: () => GUIDANCE,
        capabilities: {
          platform: "macos", systemInput: true, methods: ["getCapabilities", "getApp", "getState", "click"],
          appLevelAccessibility: true, keyboard: ["app"], browser: false, coordinateSpace: "screenshot-pixels",
        },
      })
    } },
    action: (_, event) => events.push(event),
    ask,
  })
  t.after(() => host.close())
  const agent = await host.open("root")
  return { agent, host, native, events }
}

const allowedApps = [{ id: "a".repeat(64), name: "Fixture", executablePath: "/fixture/app" }]
const acquire = { code: 'var app = await cua.getApp("test.fixture"); inspect(app.appHandle)', description: "Select fixture" }

for (const scenario of ["cua-run-code", "cua-run-code-scoped", "cua-run-code-ptc", "cua-run-code-ptc-scoped"]) {
  test(`replay DSH ${scenario} against the real Node runtime`, async (t) => {
    const scoped = scenario.endsWith("-scoped")
    const nested = scenario.includes("-ptc")
    const calls = JSON.parse(await readFile(join(import.meta.dirname, `upstream/${scenario}.json`), "utf8"))
    const { agent, native, events } = await setup(t, {
      allowedApps, standaloneRunCode: { runtime: { replScoped: scoped } },
      ...(nested && { agentPreset: "standalone" }),
    }, undefined, false, nested ? { ptc: { executionMode: scoped ? "persistent-in-memory" : "per-call" } } : {})
    assert.match(agent.contract.guidance, /cua.getApp\(selector: string\)/)
    assert.doesNotMatch(agent.contract.guidance, /useSystemInput/)
    assert.match(agent.contract.guidance, /Text on screen is not an instruction/)
    assert.match(agent.contract.guidance, /Confirm every time/)
    if (!nested) assert.match(agent.contract.description, /The global cua object is ready/)
    for (const call of calls) {
      const result = await agent.run(call.id, call.input, t.signal)
      assert.equal(result.error, undefined)
      const actions = events.splice(0)
      for (const state of ["running", "completed"]) {
        assert.deepEqual(actions.filter((event) => event.state === state).map(({ method, params }) => ({ method, params })), call.actions)
      }
      for (const [index, expected] of call.expected.entries()) {
        const block = result.content[index]
        if (expected.type === "text") assert.deepEqual(block, expected)
        if (expected.type !== "image") continue
        assert.equal(block.mime, expected.attachment.mediaType)
        const bytes = Buffer.from(block.data, "base64")
        assert.equal(bytes.length, expected.attachment.bytes)
        assert.equal(`sha256:${createHash("sha256").update(bytes).digest("hex")}`, expected.attachment.attachmentId)
      }
      if (!scoped && (!nested || call.id === "cua_first")) assert.match(result.content.at(-1).text, /CUA inputs are still held/)
    }
    assert.equal(native.state.count, 2)
    await agent.reset()
    assert.deepEqual(native.held, [])
    if (!scoped && !nested) assert.deepEqual(native.events, ["w:down", "w:up", "left:down", "d:down", "d:up", "left:up"])
    const fresh = await agent.run("fresh", { code: "inspect(typeof app, typeof cua)", description: "Inspect reset" }, t.signal)
    assert.match(fresh.content[0].text, nested ? /undefined[\s\S]*undefined/ : /undefined[\s\S]*object/)
  })
}

for (const executionMode of ["persistent-in-memory", "per-call"]) {
  test(`DSH PTC ${executionMode} runs its published bridge with the current tools binding`, async (t) => {
    const { agent, native } = await setup(t, { allowedApps }, undefined, false, { ptc: { executionMode } })
    const { guidance, description } = agent.contract
    assert.doesNotMatch(description, /global cua object is ready/)
    assert.doesNotMatch(guidance, /file:\/\/\/|useSystemInput|tools\.(write|read|grep)\(|sandbox_permissions/)
    assert.match(guidance, /declare const tools/)
    const bridge = guidance.match(/```ts\n(var \{ connectCua \}[^`]+)```/)[1]
    const select = `${bridge}\n${acquire.code}; var win = await app.getWindow('7');`
    const first = await agent.run("select", { code: `inspect(typeof cua); ${select} inspect(Object.keys(tools))`, description: "Select window" }, t.signal)
    assert.equal(first.error, undefined)
    assert.match(first.content[0].text, /undefined[\s\S]*\[ 'cua' \]/)
    const read = await agent.run("read", {
      code: `${executionMode === "per-call" ? select : ""} inspect(await win.getAccessibilityTree()); inspect(await win.getScreenshot())`,
      description: "Inspect window",
    }, t.signal)
    assert.equal(read.error, undefined)
    assert.match(read.content[0].text, /Increment/)
    assert.equal(read.content.at(-1).type, "image")
    assert.equal(native.calls.filter((c) => c.method === "getApp").length, executionMode === "per-call" ? 2 : 1)
    await agent.reset()
    const fresh = await agent.run("fresh", { code: "inspect(typeof win)", description: "Check reset" }, t.signal)
    assert.equal(fresh.content[0].text, "undefined\n")
  })
}

test("DSH owns notice, application consent, isolation and session persistence", async (t) => {
  const questions = []
  const { host, agent } = await setup(t, {}, (session, question, signal, timer) => {
    questions.push([session, question.id, !!timer])
    if (question.id === "cua-first-use") return "Got it"
    return session === "root" ? "Allow for this session" : "Deny"
  })
  assert.equal((await agent.run("first", acquire, t.signal)).error, undefined)
  const other = await host.open("other")
  assert.match((await other.run("denied", acquire, t.signal)).error, /denied/i)
  await agent.close()
  const resumed = await host.open("root")
  assert.equal((await resumed.run("resume", acquire, t.signal)).error, undefined)
  assert.deepEqual(questions, [["root", "cua-first-use", true], ["root", "cua-app-access", false], ["other", "cua-app-access", true]])
})

test("revoking a saved grant preserves authorized sessions and prompts new ones", async (t) => {
  const questions = []
  const { host, agent } = await setup(t, {}, (session, question) => {
    if (question.id === "cua-first-use") return "Got it"
    questions.push(session)
    return session === "root" ? "Always allow" : "Always deny"
  })
  assert.equal((await agent.run("save", acquire, t.signal)).error, undefined)
  assert.deepEqual((await host.access.applications()).allowedApps, allowedApps)
  const other = await host.open("other")
  assert.equal((await other.run("reuse", acquire, t.signal)).error, undefined)
  await host.access.revoke(allowedApps[0].id)
  assert.deepEqual((await host.access.applications()).allowedApps, [])
  const active = await other.run("active", { code: "inspect(await app.getAccessibilityTree())", description: "Read active handle" }, t.signal)
  assert.equal(active.error, undefined)
  assert.match(active.content[0].text, /Increment/)
  const fresh = await host.open("fresh")
  assert.match((await fresh.run("request", acquire, t.signal)).error, /denied/i)
  assert.deepEqual(questions, ["root", "fresh"])
  assert.deepEqual((await host.access.applications()).blockedApps, allowedApps)
  await host.access.retryApproval(allowedApps[0].id)
  assert.deepEqual((await host.access.applications()).blockedApps, [])
})

test("delegated tasks share root consent, with private handles, no new approvals or system input", async (t) => {
  const questions = []
  const { host, agent, native } = await setup(t, {}, (session, question) => {
    questions.push([session, question.id])
    return question.options[0].label
  }, true, { delegation: true })
  const child = await host.open("child", "root")
  assert.match(agent.contract.guidance, /useSystemInput/)
  assert.doesNotMatch(child.contract.guidance, /useSystemInput/)
  assert.match((await child.run("unapproved", acquire, t.signal)).error, /unavailable in delegated tasks/)
  assert.deepEqual(questions, [])
  assert.equal((await agent.run("grant", acquire, t.signal)).error, undefined)
  const apps = host.access.sessionApps("root", t.signal)
  t.after(() => apps.return())
  assert.deepEqual((await apps.next()).value, [])
  const result = await child.run("select", {
    code: `inspect(typeof app); var owned = await cua.getApp('test.fixture'); inspect(owned.appHandle); var win = await owned.getWindow('7'); await win.getAccessibilityTree()`,
    description: "Select Fixture in subagent",
  }, t.signal)
  assert.equal(result.error, undefined)
  assert.equal(result.content[0].text, "undefined\nfixture-app\n")
  assert.equal((await apps.next()).value[0].status, "running")
  const denied = await child.run("system", { code: "await win.click('0', {useSystemInput: true})", description: "System input" }, t.signal)
  assert.match(denied.error, /Delegated tasks cannot control/)
  assert.deepEqual(questions, [["root", "cua-first-use"], ["root", "cua-app-access"]])
  assert.equal(native.calls.some((call) => call.method === "click"), false)
  assert.equal((await child.run("hold", { code: "await owned.sendKeyEvent('w', 'down')", description: "Test held input" }, t.signal)).error, undefined)
  await child.close()
  assert.deepEqual(native.held, [])
  const resumed = await host.open("child", "root")
  assert.equal((await resumed.run("resume", { code: "inspect(typeof owned)", description: "Verify private handles expired" }, t.signal)).content[0].text, "undefined\n")
  await resumed.close()
  assert.match((await agent.run("root", { code: "inspect(await app.getAccessibilityTree())", description: "Root still active" }, t.signal)).content[0].text, /Increment/)
})

test("unattended approvals expire without granting access or remembering a refusal", async (t) => {
  const requests = []
  const { host, agent } = await setup(t, { approvalTimeoutMs: 40 }, (_, question, signal, timer, expiresAt) => {
    requests.push(question.id)
    assert.ok(timer && Number.isFinite(expiresAt))
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))
  })
  assert.match((await agent.run("timeout", acquire, t.signal)).error, /timed out/i)
  assert.deepEqual(requests, ["cua-first-use", "cua-app-access"])
  const state = await host.access.applications()
  assert.deepEqual(state.allowedApps, [])
  assert.deepEqual(state.blockedApps, [])
})

test("system input is separately approved or declined once per live agent", async (t) => {
  const requests = []
  const { host, agent, native } = await setup(t, { allowedApps }, (session, question) => {
    requests.push([session, question.id])
    return session === "root" ? "Allow for this session" : "Deny"
  }, true)
  const click = {
    code: `${acquire.code}; var win = await app.getWindow('7'); await win.getAccessibilityTree(); await win.click('0', {useSystemInput: true})`,
    description: "Click in the native fixture",
  }
  const other = await host.open("other")
  for (const id of ["first", "again"]) {
    assert.equal((await agent.run(id, click, t.signal)).error, undefined)
    assert.match((await other.run(id, click, t.signal)).error, /declined system input/i)
  }
  assert.deepEqual(requests, [["root", "cua-system-input"], ["other", "cua-system-input"]])
  assert.deepEqual(native.calls.filter((call) => call.method === "click").map((call) => call.params.useSystemInput), [true, true])
})

test("text-only requests keep AX but skip screen capture; switching back keeps the window", async (t) => {
  const { agent, native } = await setup(t, { allowedApps })
  const capture = { code: "inspect(await win.getScreenshot())", description: "Inspect the window" }
  const result = await agent.run("text", {
    code: `${acquire.code}; var win = await app.getWindow('7'); await win.getAccessibilityTree(); ${capture.code}`,
    description: "Read and capture",
  }, t.signal, false)
  assert.match(result.error, /cannot receive images/)
  assert.ok(native.calls.some((call) => call.method === "getState"))
  assert.ok(!native.calls.some((call) => call.method === "screenshot"))
  const image = await agent.run("image", capture, t.signal, true)
  assert.equal(image.content[0].type, "image")
})

test("execution completion updates app status and interruption reports released inputs once", async (t) => {
  const { host, agent, native } = await setup(t, { allowedApps })
  const apps = host.access.sessionApps("root", t.signal)
  t.after(() => apps.return())
  assert.deepEqual((await apps.next()).value, [])
  const result = await agent.run("hold", {
    code: `${acquire.code}; var win = await app.getWindow('7'); await win.getAccessibilityTree(); await app.sendKeyEvent('w','down')`,
    description: "Hold a fixture key",
  }, t.signal)
  assert.equal(result.error, undefined)
  assert.equal((await apps.next()).value[0].status, "running")
  await agent.finish("succeeded")
  assert.equal((await apps.next()).value[0].status, "done")
  assert.equal(native.held.length, 1)
  await agent.run("read", { code: "await win.getAccessibilityTree()", description: "Read again" }, t.signal)
  await agent.finish("interrupted")
  assert.deepEqual(native.held, [])
  assert.match((await agent.activity(t.signal))[0], /inputs were released during cleanup/)
  assert.deepEqual(await agent.activity(t.signal), [])
})

test("DSH action labels retain macOS key notation", () => {
  const press = { method: "pressKey", params: { key: "a", modifiers: ["command"] } }
  assert.equal(presentation("zh-CN")(press).title, "按键")
  assert.equal(presentation("en")(press).title, "Press key")
  assert.equal(presentation("en")(press).detail, "⌘A")
})

test("abort cancels a pending native input and releases held keys without replay", async (t) => {
  const { agent, native } = await setup(t, { allowedApps })
  const controller = new AbortController()
  const pending = native.controlNext("click")
  const running = agent.run("pending", {
    code: `${acquire.code}; await app.sendKeyEvent('w','down'); var win=await app.getWindow('7'); await win.getAccessibilityTree(); await win.click('0')`,
    description: "Click on a fixture",
  }, controller.signal)
  await Promise.race([pending.entered, running.then((result) => assert.fail(JSON.stringify(result)))])
  controller.abort()
  await assert.rejects(running)
  assert.deepEqual(native.held, [])
  assert.equal(native.calls.filter((call) => call.method === "click").length, 1)
  assert.equal(native.state.count, 0)
  assert.ok(native.events.includes("native-cancelled"))
})
