const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

module.exports = plugin.defineWindow((ctx) => {
    const server = ctx.GetService("Server");
    const dialog = ctx.GetService("Dialog");
    const i18n = ctx.GetService("I18n");
    const signal = ctx.CreateSignal();
    const tr = (en, zh) => i18n.Locale().id.startsWith("zh") ? zh : en;
    const editor = (value) => ctx.CreateEditor(String(value ?? ""));
    const value = (field) => field.Text().trim();
    const packages = {
        compatible: "@ai-sdk/openai-compatible",
        response: "@ai-sdk/openai",
        anthropic: "@opencode/ai/providers/anthropic-compatible",
    };
    let state = null;
    let sequence = 0;

    function pair(key, entry) {
        return { key: editor(key), entry: editor(entry), uid: ++sequence };
    }

    function model(protocol, id, entry) {
        const anthropic = protocol === "anthropic";
        const fields = entry ? {} : {
            options: anthropic ? { thinking: { type: "enabled", budgetTokens: 8192 } } : { reasoningEffort: "high" },
            modalities: { input: anthropic ? ["text", "image"] : ["text"], output: ["text"] },
        };
        if (!entry && !anthropic) fields.variants = { high: { reasoningEffort: "high" } };
        for (const key of Object.keys(entry || {})) {
            if (key !== "name" && key !== "limit" && key !== "capabilities") fields[key === "settings" ? "options" : key] = entry[key];
        }
        if (entry?.capabilities) {
            const caps = entry.capabilities;
            if (caps.input || caps.output) fields.modalities = { input: caps.input, output: caps.output };
        }
        return { uid: ++sequence, id: editor(id), name: editor(entry?.name), expanded: false,
            context: editor(entry?.limit?.context ?? 200000), output: editor(entry?.limit?.output ?? 16000),
            fields: Object.keys(fields).map((key) => pair(key, JSON.stringify(fields[key]))) };
    }

    async function open(input) {
        const request = { phase: "loading" };
        state = request;
        dialog.Open("main");
        try {
            const res = await server.RequestAsync("GET", "/api/config");
            if (state !== request) return;
            if (!res.ok) throw Error(res.error || String(res.status));
            const providers = {};
            for (const doc of res.json.data || res.json) {
                if (doc.type === "document") Object.assign(providers, doc.info.providers || {});
            }
            const id = input.includes(":") ? input.slice(input.indexOf(":") + 1) : "";
            const entry = providers[id];
            if (id && !entry) throw Error(tr("Provider is not configured", "该提供商未在配置文件中定义"));
            const pkg = entry?.package || "";
            const protocol = input === "anthropic" || pkg.includes("anthropic") ? "anthropic" : pkg.endsWith("/openai") ? "response" : "compatible";
            const headers = Object.keys(entry?.headers || {}).map((key) => pair(key, entry.headers[key]));
            const models = Object.keys(entry?.models || {}).map((key) => model(protocol, key, entry.models[key]));
            state = { phase: input.startsWith("remove:") ? "remove" : "form", protocol, existing: Object.keys(providers), editing: !!id,
                id: editor(id), name: editor(entry?.name), url: editor(entry?.settings?.baseURL || (protocol === "anthropic" ? "https://api.anthropic.com/v1" : "")),
                key: editor(entry?.env?.length ? "{env:" + entry.env[0] + "}" : entry?.settings?.apiKey),
                headers, models: models.length ? models : [model(protocol)] };
        } catch (e) {
            if (state !== request) return;
            state = { phase: "failed", error: String(e) };
        }
        signal.Fire();
    }

    function entries(rows, json) {
        const result = {};
        for (const row of rows) {
            const key = value(row.key);
            const raw = value(row.entry);
            if (!key && !raw) continue;
            if (!key || !raw || key in result) throw Error(tr("Missing or duplicate field: ", "属性缺失或重复：") + key);
            result[key] = json ? JSON.parse(raw) : raw;
        }
        return result;
    }

    function config(f, id) {
        if (!/^[a-zA-Z0-9_-]+$/.test(id) || !value(f.name) || !/^https?:\/\/[^\s/]+/.test(value(f.url))) throw Error(tr("Check ID, name and URL", "请检查 ID、名称与地址"));
        if (!f.editing && f.existing.includes(id)) throw Error(tr("Provider ID already exists", "提供商 ID 已存在"));
        const models = {};
        for (const m of f.models) {
            const mid = value(m.id);
            const limit = { context: Number(value(m.context)), output: Number(value(m.output)) };
            if (!mid || mid in models || !Object.values(limit).every(n => Number.isSafeInteger(n) && n > 0)) throw Error(tr("Check model IDs and limits", "请检查模型 ID 和 Token 限制"));
            models[mid] = { ...entries(m.fields, true), name: value(m.name) || mid, limit };
        }
        const options = { baseURL: value(f.url), headers: entries(f.headers, false) };
        const result = { npm: packages[f.protocol], name: value(f.name), options, models };
        const key = value(f.key);
        if (key.startsWith("{env:") && key.endsWith("}")) result.env = [key.slice(5, -1)];
        else if (key) options.apiKey = key;
        return result;
    }

    async function save(f) {
        if (state !== f || f.phase === "saving") return;
        const phase = f.phase;
        try {
            const id = value(f.id);
            const entry = phase === "remove" ? null : config(f, id);
            f.phase = "saving";
            signal.Fire();
            const res = await server.RequestAsync("PATCH", "/api/experimental/config", { provider: { [id]: entry } });
            if (state !== f) return;
            if (!res.ok) throw Error(res.error || String(res.status));
            dialog.Close();
        } catch (e) {
            if (state !== f) return;
            f.phase = phase;
            f.error = String(e);
            signal.Fire();
        }
    }

    function render(f) {
        const label = (text) => ui.text(text, { size: 13, color: "text-chrome" });
        const btn = (text, action) => ui.button({ text, variant: "neutral", onPress: () => { action(); signal.Fire(); } });
        const field = (key, editor, placeholder, options) => ui.field({ key, editor, placeholder, w: "full", dir: "ltr", ...options });
        const line = (children) => ui.row({ w: "full", align: "center", gap: 8 }, children);
        const body = [];
        const pairs = (rows) => {
            for (const item of rows) body.push(line([field("k" + item.uid, item.key, "Key"), field("v" + item.uid, item.entry, "Value"), btn("−", () => rows.splice(rows.indexOf(item), 1))]));
        };
        if (f.phase === "form") {
            body.push(label(f.protocol === "anthropic" ? tr("Custom Anthropic provider", "自定义 Anthropic 提供商") : tr("Custom OpenAI provider", "自定义 OpenAI 提供商")));
            if (f.protocol !== "anthropic") body.push(line(["compatible", "response"].map(p => btn((f.protocol === p ? "✓ " : "") + p, () => { f.protocol = p; }))));
            body.push(field("provider-id", f.id, "Provider ID", { disabled: f.editing }), field("name", f.name, tr("Name", "名称")), field("url", f.url, "Base URL"), field("key", f.key, "API Key / {env:NAME}", { secure: true }));
            pairs(f.headers);
            body.push(btn(tr("+ Header", "+ 请求头"), () => f.headers.push(pair())));
            for (const m of f.models) {
                const fields = [btn(m.expanded ? "▾" : "▸", () => { m.expanded = !m.expanded; }), field("id" + m.uid, m.id, "Model ID"), field("name" + m.uid, m.name, tr("Model name", "模型名称"))];
                if (f.models.length > 1) fields.push(btn("−", () => f.models.splice(f.models.indexOf(m), 1)));
                body.push(line(fields));
                if (m.expanded) {
                    body.push(label(tr("Context / output tokens", "上下文 / 输出 Token")), line([field("c" + m.uid, m.context, "Context"), field("o" + m.uid, m.output, "Output")]));
                    pairs(m.fields);
                    body.push(btn(tr("+ JSON property", "+ JSON 属性"), () => m.fields.push(pair())));
                }
            }
            body.push(btn(tr("+ Model", "+ 模型"), () => f.models.push(model(f.protocol))));
        }
        if (f.phase === "remove") body.push(label(tr("Remove provider ", "确认移除提供商 ") + value(f.id) + "?"));
        if (f.error) body.push(label(f.error));
        if (!body.length) body.push(label("…"));
        const buttons = [btn(tr("Cancel", "取消"), () => dialog.Close())];
        if (f.phase === "form" || f.phase === "remove") buttons.push(btn(f.phase === "remove" ? tr("Remove", "移除") : tr("Save", "保存"), () => save(f)));
        return ui.col({ w: "full", pad: 16, gap: 12 }, [ui.col({ w: "full", gap: 8, maxH: 440, scrollY: true }, body), line(buttons)]);
    }

    ctx.AddCommand({ id: "configure", title: tr("Custom provider", "自定义提供商"), run: input => open(input || "openai") });
    ctx.AddDialog({ id: "main", title: tr("Custom provider", "自定义提供商"), size: "large",
        render: v => state ? v.Memo("providers", signal.Version(), () => render(state)) : null,
        onDismiss: () => { state = null; } });
});
