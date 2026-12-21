import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { writeFileSync } from "node:fs"
import { copyFile, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { fixture } from "./native.mjs"
import { retina } from "./retina.mjs"

for (const name of ["cua-ptc", "cua-ptc-scoped"]) {
  test(`replay DSH ${name} with macOS activity, AX failures and output truncation`, async (t) => {
    const calls = JSON.parse(await readFile(new URL(`./upstream/${name}.json`, import.meta.url), "utf8"))
    const scoped = name.endsWith("-scoped")
    const actions = []
    const questions = []
    let writability
    const options = {
      ptc: { executionMode: scoped ? "persistent-in-memory" : "per-call", maxOutputBytes: 4096 },
      systemInput: !scoped,
      ask(_, question) {
        questions.push(question.id)
        return "Allow for this session"
      },
      action(_, event) {
        if (event.state === "running") actions.push({ method: event.method, params: event.params })
        if (writability && event.method === "setValue" && event.state === "error") writeFileSync(writability, "AXSelectedTextRange")
      },
    }
    await fixture(options, async (agent, profile) => {
      if (!scoped) await copyFile(new URL("./upstream/fixture-activity.json", import.meta.url), join(profile, "fixture-activity.json"))
      assert.deepEqual(await agent.activity(t.signal), [])
      for (const call of calls) {
        // Original recordings write fixture switches inside a writable workspace.
        // Drive the same switches externally so the real read-only policy stays on.
        const marker = call.input.code.match(/await writeFile\('(fixture-[^']+)'/u)?.[1]
        const path = marker && join(profile, marker)
        writability = marker === "fixture-ax-writability-failure" ? path : undefined
        if (marker) await writeFile(path, writability ? "AXValue" : "")
        const code = call.input.code
          .replace(/await (?:writeFile|unlink)\('fixture-.*?\);/g, "")
          .replace("pathToFileURL(resolve('cua-bridge.mjs')).href", scoped ? "'./cua-bridge.mjs'" : "'@deepseek-ai/dsh-cua/bridge'")
        const result = await agent.run(call.id, { ...call.input, code }, t.signal)
        if (marker) await rm(path, { force: true })
        if (call.id === "cua-ptc-no-system-gap") assert.match(result.error, /USER_ACTIVE/)
        else assert.equal(result.error, undefined, `${call.id}: ${result.error}`)
        assert.deepEqual(actions.splice(0), call.actions)
        for (const [i, expected] of call.expected.entries()) {
          const actual = result.content[i]
          if (expected.type === "image") {
            const hash = createHash("sha256").update(Buffer.from(actual.data, "base64")).digest("hex")
            assert.equal(`sha256:${hash}`, expected.attachment.attachmentId)
          } else {
            assert.equal(actual.text, expected.text.replace("danger-full-access", "read-only; enforcement: full"))
          }
        }
        if (call.id === "cua-ptc-activity-without-inspect") {
          const expected = await readFile(new URL("./upstream/cua-ptc-activity.txt", import.meta.url), "utf8")
          assert.deepEqual(await agent.activity(t.signal), [expected.trimEnd()])
        }
        assert.deepEqual(await agent.activity(t.signal), [])
      }
    })
    assert.deepEqual(questions, scoped ? [] : ["cua-system-input"])
  })
}

test("Retina coordinates follow the resized image and expire on a new window size", async (t) => {
  const image = await retina(t.signal)
  assert.equal(image.mime, "image/jpeg")
})
