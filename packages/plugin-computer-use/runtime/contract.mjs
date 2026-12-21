import { readFile } from "node:fs/promises"
import { CUA_PROMPT_SECTION_NAME, withHeldInputGuidance } from "@deepseek-ai/dsh-cua/guidance"
import { ToolStep } from "@deepseek-ai/dsh-tools/pipeline"

// The provider normally publishes these rules as a mandatory runtime skill. Scope
// them to the attached tool here, without resolving a same-named local skill.
const rules = new URL("assets/computer-use.md", import.meta.resolve("@deepseek-ai/dsh-cua/package.json"))

export async function contract(ctx, agent, name, systemInput, delegation) {
  const tool = ctx.tools.get(name, agent)
  const toolStep = ToolStep.capture(ctx.tools, agent)
  const assembly = await ctx.systemPrompt.assemble({ scope: agent, toolStep })
  const section = (name) => assembly.sections.find((s) => s.name === name)?.text
  const operations = section(CUA_PROMPT_SECTION_NAME)
  const sdk = section("tools:sdk")
  const policy = (await readFile(rules, "utf8")).trimEnd()
  if (!tool || !operations || !policy || !ctx.get("cuaPrograms") || (name === "run_code" && !sdk)) {
    throw new Error("Computer use provider failed to register its tool and guidance")
  }
  const properties = tool.parameters.properties
  // Keep the OpenCode permission, timeline and tool name stable across DSH
  // presets. Only the computer-use bindings are installed in the Node runtime.
  const guidance = (catalog, input) => [
    "The complete Computer Use rules are included below. Follow them for this connection. Do not load another computer-use skill.",
    input ? policy : policy.replace(/use `useSystemInput: true` on .*? If system input is disabled, do not/, "disabled for this connection. Do not"),
    sdk && sdk.replace(/\brun_code\b/g, "cua_run_code").replace(/; for example, `inspect\(await tools\.read.*$/m, "."),
    catalog
      .replace("In persistent PTC, capture a large tree", "Capture a large tree")
      .replace(import.meta.resolve("@deepseek-ai/dsh-cua/bridge"), ctx.get("ptcRuntime")?.retainsState ? "./cua-bridge.mjs" : "@deepseek-ai/dsh-cua/bridge")
      .replace("After a successful run_code or cua_run_code", "After a successful cua_run_code")
      .replace(" A client pause between completed MCP calls is not observable by the server, so held input can remain pressed.", "")
      .replace(" If needed, save it to a new workspace file with node:fs/promises and use the session’s file tools to search it.", "")
      .replace(/Filter its lines in memory, or save it .*? Use inspect/, "Filter its lines in memory. Use inspect")
      .replace(" Use element ids from the file only while that observation is current.", ""),
    "Use cua_run_code for these programs. Its tools object is separate from OpenCode Code Mode. Use other session tools outside it.",
  ].filter(Boolean).join("\n\n").replaceAll("DSH", "OpenCode")
  const base = {
    description: tool.description
      .replace("Approved sandbox escalations use a fresh environment and discard its variables afterward. ", "")
      .replace(/Each program starts in the Session's current directory\.[\s\S]*?Earlier effects may/, "Programs run in an isolated temporary directory under a read-only file policy. Sandbox escalation is unavailable. Earlier effects may"),
    parameters: {
      ...tool.parameters,
      properties: { code: properties.code, description: properties.description, timeoutMs: properties.timeoutMs },
    },
    guidance: guidance(operations, systemInput),
  }
  if (!delegation) return base
  // DSH registers the system-input signatures for the entire provider. Its
  // SystemInputControl rejects them for subagents, even with root approval.
  const delegated = systemInput ? guidance(await backgroundCatalog(operations), false) : base.guidance
  return {
    ...base,
    guidance: `${base.guidance}\n\nSubagents can use applications you already have permission to access. They cannot request new access or use system input. Each has its own variables and handles.`,
    delegated: `${delegated}\n\nThis is a delegated task. Use only applications already approved for the main task. You cannot request new access or use system input. Report missing access to the main task. Variables and handles are private to this task and expire when it ends.`,
  }
}

async function backgroundCatalog(operations) {
  const { GUIDANCE } = await import("@deepseek-ai/dsh-cua-macos")
  // Keep the live provider's limits and PTC initialization after its macOS catalog.
  const limits = operations.indexOf("\n\nAccessibility tree defaults:")
  if (limits < 0) throw new Error("Missing computer use provider limits")
  return withHeldInputGuidance(GUIDANCE).replace("System input is disabled by the user in Computer Use settings", "System input is disabled in delegated tasks") + operations.slice(limits)
}
