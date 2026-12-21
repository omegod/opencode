import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { openHost } from "../host.mjs"
import { startFixtureHost } from "./upstream/fixture-host.mjs"

// Exercise the macOS provider and its real shared socket protocol. Only the
// executable at the other end is replaced with DSH's deterministic fixture.
export async function fixture(options, run) {
  const profile = await mkdtemp(join(tmpdir(), "opencode-cua-native-"))
  try {
    const helperPath = join(profile, "native-helper.mjs")
    const source = await readFile(new URL("./upstream/native-helper.mjs", import.meta.url), "utf8")
    await writeFile(helperPath, source.replace("#!/usr/bin/env node", `#!${process.execPath}`), { mode: 0o700 })
    const stop = await startFixtureHost(helperPath)
    try {
      const host = await openHost({
        ...options, profile, provider: await import("@deepseek-ai/dsh-cua-macos"),
        settings: { helperPath, allowedApps: [{ id: "a".repeat(64), name: "Fixture", executablePath: "/fixture/app" }] },
      })
      try {
        const agent = await host.open("root")
        try {
          return await run(agent, profile, host)
        } finally {
          await agent.close()
        }
      } finally {
        await host.close()
      }
    } finally {
      await stop()
    }
  } finally {
    await rm(profile, { recursive: true, force: true })
  }
}
