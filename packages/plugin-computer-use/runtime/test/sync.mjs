// Refresh the upstream replay data deliberately. Running the tests themselves is offline.
import { createHash } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

const revision = "9e7a0955611d0ce6ad198b8b750cbb90ee1d120b"
const output = join(import.meta.dirname, "upstream")
await mkdir(output, { recursive: true })
async function source(file, hash) {
  const path = `snapshots/session/${file}`
  const text = process.argv[2]
    ? await readFile(join(process.argv[2], path), "utf8")
    : await fetch(`https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/${revision}/${path}`).then((r) => r.text())
  if (createHash("sha256").update(text).digest("hex") !== hash) throw new Error(`Unexpected upstream file: ${path}`)
  return text
}

await Promise.all([
  ["cua-run-code/native-channel.mjs", "18ebe902b6aef110306e98aa53026002d9f95557020611930a335cbb86c509cc"],
  ["cua-run-code/provider.mjs", "c60444ab4b4ea1fe1229e4b22dcf820d03597b16814a032efa3da61d29f58452"],
  ["cua-native/fixture-host.mjs", "1a1fd5735db3e0c52abcf1ebb0ae4ffa6d3e9e43b2c90a91a747d64d1a6d5fc0"],
  ["cua-native/workspace/native-helper.mjs", "490d2223b0c6a97ebb3bb76e806014ee36e3470cf82b262ee680e66cf1451b3a"],
  ["cua-ptc/workspace/fixture-activity.json", "84c953b09fff1e508cc56393146f326d74f7d0bbca57b10b5319a0adafae9cc7"],
].map(async ([file, hash]) => writeFile(join(output, file.split("/").at(-1)), await source(file, hash))))

for (const [name, hash] of [
  ["cua-run-code", "1f764df298652d493e50f4acf545b57d1f72e98da0df7319a4e8024c058f5d96"],
  ["cua-run-code-scoped", "f94f5fa8217167019b5eb418f73bef807aa7044db502fe9240409817f6d3acc2"],
  ["cua-run-code-ptc", "1025fa19432b275d4653f31db78547b736a80062f641786f19d243ed97614499"],
  ["cua-run-code-ptc-scoped", "fa56dadf5a3f4177181370b7df437da3373164d01ddec78c06b015234fca886b"],
  ["cua-ptc", "bb16726105beb25116d7b253b918270d202e6503b690ba555f095011fdaa4096"],
  ["cua-ptc-scoped", "2b6d38fbd9d9feb2ba8e5228fc2426f5b20c3bc9fbfd1dec714716588c062b57"],
]) {
  const log = await source(`${name}/session.v4.jsonl`, hash)
  const rows = log.trim().split("\n").map((line) => JSON.parse(line))
  const activity = rows.find((row) => row.type === "user/message" && row.data.source?.kind === "cua-activity")
  if (activity) await writeFile(join(output, `${name}-activity.txt`), activity.data.content[0].text + "\n")
  const calls = rows.filter((row) => row.type === "tool/call").map(({ data }) => ({
    id: data.callId,
    input: JSON.parse(data.arguments),
    actions: rows.filter((row) => row.type === "tool/ptc-dispatch" && row.data.name === "cua" && row.data.rootCallId === data.callId)
      .map((row) => row.data.arguments),
    expected: rows.find((row) => row.type === "tool/result" && row.data.message.toolCallId === data.callId).data.message.content,
  }))
  await writeFile(join(output, `${name}.json`), JSON.stringify(calls, null, 2) + "\n")
}
