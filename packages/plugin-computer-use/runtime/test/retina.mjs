import assert from "node:assert/strict"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import sharp from "sharp"
import { fixture } from "./native.mjs"

export function retina(signal) {
  return fixture({}, async (agent, dir) => {
    const capture = {
      file: "retina.png", pixelWidth: 3200, pixelHeight: 2000,
      bounds: { x: 40, y: 60, width: 1600, height: 1000 },
    }
    await Promise.all([
      writeFile(join(dir, "observe-helper"), ""),
      writeFile(join(dir, "fixture-screenshot.json"), JSON.stringify(capture)),
      sharp({ create: { width: 3200, height: 2000, channels: 3, background: "#ffaa11" } }).png().toFile(join(dir, capture.file)),
    ])
    const run = (id, code) => agent.run(id, { code, description: id }, signal)
    const result = await run("capture", `var app = await cua.getApp('test.fixture'); var win = await app.getWindow('7'); inspect(await win.getScreenshot())`)
    assert.equal(result.error, undefined)
    const image = result.content[0]
    const metadata = await sharp(Buffer.from(image.data, "base64")).metadata()
    assert.deepEqual([metadata.width, metadata.height], [2000, 1250])
    assert.equal((await run("absolute", "await win.click([1500, 625])")).error, undefined)
    assert.match((await run("outside", "await win.click([2000, 0])")).error, /outside the latest screenshot/)
    // The fixture next reports a 320×200 pt window via AX.
    assert.match((await run("resize", "await win.getAccessibilityTree(); await win.click([120, 90])")).error, /fresh screenshot/)
    assert.equal((await run("relative", "await win.click([750, 500], { relative: true })")).error, undefined)
    const events = (await readFile(join(dir, "helper-events.jsonl"), "utf8")).trim().split("\n").map(JSON.parse)
    assert.deepEqual(events.filter((e) => e.method === "click").map(({ params }) => [params.x, params.y]), [[1200, 500], [240, 100]])
    return image
  })
}

// Core passes the returned bytes through its real normalization path.
if (import.meta.main) process.stdout.write(JSON.stringify(await retina(AbortSignal.timeout(15_000))))
