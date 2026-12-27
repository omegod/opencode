const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

module.exports = plugin.defineWindow((ctx) => {
    const server = ctx.GetService("Server");
    const dialog = ctx.GetService("Dialog");
    const popover = ctx.GetService("Popover");
    const layout = ctx.GetService("Layout");
    const toast = ctx.GetService("Toast");
    const i18n = ctx.GetService("I18n");
    const signal = ctx.CreateSignal();
    const tr = (en, zh) => i18n.Locale().id.startsWith("zh") ? zh : en;
    const editor = (value) => {
        const text = String(value ?? "");
        const field = ctx.CreateEditor(text);
        if (field.Text() !== text) field.SetText(text);
        return field;
    };
    const text = (field) => field.Text().trim();
    const packages = {
        compatible: "@ai-sdk/openai-compatible",
        response: "@ai-sdk/openai",
        anthropic: "@opencode/ai/providers/anthropic-compatible",
    };
    const ID = /^[a-z0-9][a-z0-9-_]*$/;
    const TOKENS = /^\d+$/;
    const PROTOCOLS = [
        { value: "compatible", label: "Compatible" },
        { value: "response", label: "Response" },
    ];
    const PROTOCOL_POPOVER = "protocol";
    const PROTOCOL_TRIGGER = "providers-protocol-trigger";
    let state = null;
    let sequence = 0;

    function pair(key = "", entry = "") {
        return { key: editor(key), entry: editor(entry), uid: ++sequence };
    }

    function defaults(protocol) {
        if (protocol === "anthropic") {
            return {
                options: { thinking: { type: "enabled", budgetTokens: 8192 } },
                modalities: { input: ["text", "image"], output: ["text"] },
            };
        }
        return {
            options: { reasoningEffort: "high" },
            modalities: { input: ["text", "image"], output: ["text"] },
            variants: { high: { reasoningEffort: "high" } },
        };
    }

    // Rebuild one model row from the normalized config: native `settings`, `capabilities` and
    // `variants` (an array) become the legacy `options`, `modalities` and variants object that
    // `provider.<id>` expects on disk.
    function model(protocol, id = "", entry = null) {
        const fallback = defaults(protocol);
        const values = entry
            ? {
                options: entry.settings ?? fallback.options,
                modalities: {
                    input: entry.capabilities?.input ?? fallback.modalities.input,
                    output: entry.capabilities?.output ?? fallback.modalities.output,
                },
            }
            : fallback;
        if (entry?.variants) {
            values.variants = Array.isArray(entry.variants)
                ? Object.fromEntries(entry.variants.map((variant) => [
                    variant.id,
                    variant.settings ?? Object.fromEntries(Object.entries(variant).filter(([key]) => key !== "id")),
                ]))
                : entry.variants;
        }
        return {
            uid: ++sequence,
            id: editor(id),
            name: editor(entry?.name ?? ""),
            expanded: false,
            context: editor(String(entry?.limit?.context ?? 300000)),
            output: editor(String(entry?.limit?.output ?? 16000)),
            fields: Object.entries(values).map(([key, value]) => pair(key, JSON.stringify(value))),
        };
    }

    function protocolTrigger(f, disabled) {
        const open = popover.IsOpen(PROTOCOL_POPOVER);
        const current = PROTOCOLS.find((option) => option.value === f.protocol);
        const toggle = () => {
            if (state !== f || disabled) return;
            if (open) return popover.Close();
            popover.Open({ id: PROTOCOL_POPOVER, anchorKey: PROTOCOL_TRIGGER, triggerKey: PROTOCOL_TRIGGER });
            layout.Focus(`protocol-option-${f.protocol}`);
        };
        return ui.frame({
            key: PROTOCOL_TRIGGER,
            role: "button",
            label: `${tr("Protocol", "协议格式")}: ${current.label}`,
            direction: "row",
            w: "full",
            h: 32,
            pl: 12,
            pr: 8,
            gap: 8,
            align: "center",
            radius: 6,
            fill: open ? "surface-hover" : "bg-base",
            border: "border-base",
            borderWidth: 1,
            hover: "surface-hover",
            press: "surface-press",
            disabled,
            focusable: !disabled,
            keys: ["Enter", "ArrowDown", "ArrowUp"],
            onKey: toggle,
            onPress: toggle,
        }, [
            ui.text(current.label, {
                size: 13,
                weight: "regular",
                lineHeight: 16,
                tracking: -0.04,
                color: "text-base",
                grow: 1,
                shrink: true,
                minW: 0,
                truncate: true,
            }),
            ui.box({ w: 16, h: 16, shrink: false, rotate: open ? 180 : 0 }, [
                ui.icon("select-chevron", { size: 16, color: "icon-weak" }),
            ]),
        ]);
    }

    function protocolMenu() {
        const f = state;
        if (f?.phase !== "form" || f.submit.phase === "saving") return null;
        return ui.listbox({
            key: "protocol-options",
            label: tr("Protocol", "协议格式"),
            focusGroup: true,
            w: "full",
            minW: 160,
            pad: 4,
            gap: 2,
            fill: "surface-1",
            radius: 6,
            shadow: "floating",
        }, PROTOCOLS.map((option) => {
            const selected = f.protocol === option.value;
            const choose = () => {
                if (state !== f || f.submit.phase === "saving") return;
                f.protocol = option.value;
                popover.Close();
                signal.Fire();
            };
            return ui.option({
                key: `protocol-option-${option.value}`,
                label: option.label,
                selected,
                focusable: true,
                direction: "row",
                w: "full",
                h: 28,
                pl: 12,
                pr: 6,
                gap: 8,
                align: "center",
                radius: 4,
                hover: "surface-hover",
                hoverTransition: "instant",
                keys: ["Enter"],
                onKey: choose,
                onPress: choose,
            }, [
                ui.text(option.label, {
                    size: 13,
                    weight: "regular",
                    lineHeight: 16,
                    color: "text-base",
                    grow: 1,
                    minW: 0,
                    shrink: true,
                    truncate: true,
                }),
                ...(selected ? [ui.icon("check", { size: 14, color: "icon-base" })] : []),
            ]);
        }));
    }

    function reset() {
        if (popover.IsOpen(PROTOCOL_POPOVER)) popover.Close();
        state = null;
    }

    function dismiss() {
        reset();
        dialog.Close();
    }

    function providers(value) {
        const result = {};
        for (const doc of value?.data ?? value ?? []) {
            if (doc.type === "document") Object.assign(result, doc.info?.providers ?? {});
        }
        return result;
    }

    async function open(input) {
        const command = input || "openai";
        const request = { phase: "loading", command };
        state = request;
        dialog.Open("main");
        try {
            const [config, catalog] = await Promise.all([
                server.RequestAsync("GET", "/api/config"),
                server.RequestAsync("GET", "/api/provider"),
            ]);
            if (state !== request) return;
            if (!config.ok) throw Error(config.error || String(config.status));
            const configured = providers(config.json);
            const available = {};
            if (catalog.ok) for (const item of catalog.json?.data ?? catalog.json ?? []) {
                if (item?.id) available[item.id] = item;
            }
            const id = command.startsWith("edit:") ? command.slice(5) : "";
            const entry = configured[id];
            if (id && !entry) throw Error(tr("Provider is not configured", "该提供商未在配置文件中定义"));
            const pkg = entry?.package || "";
            const protocol = command === "anthropic" || pkg.includes("anthropic")
                ? "anthropic"
                : pkg.endsWith("/openai")
                    ? "response"
                    : "compatible";
            const headers = Object.entries(entry?.headers || {}).map(([key, item]) => pair(key, String(item)));
            const models = Object.entries(entry?.models || {}).map(([key, item]) => model(protocol, key, item));
            state = {
                phase: "form",
                command,
                protocol,
                editing: !!id,
                existing: new Set([...Object.keys(configured), ...Object.keys(available)]),
                id: editor(id),
                name: editor(entry?.name ?? ""),
                url: editor(entry?.settings?.baseURL || (protocol === "anthropic" ? "https://api.anthropic.com/v1" : "")),
                key: editor(entry?.env?.length ? `{env:${entry.env[0]}}` : entry?.settings?.apiKey ?? ""),
                headers: headers.length ? headers : [pair()],
                models: models.length ? models : [model(protocol)],
                submit: { phase: "idle" },
            };
        } catch (e) {
            if (state !== request) return;
            state = { phase: "failed", command, error: String(e) };
        }
        signal.Fire();
    }

    function json(input) {
        try {
            return { ok: true, value: JSON.parse(input) };
        } catch {
            return { ok: false };
        }
    }

    function tokens(input) {
        if (!input) return tr("Required", "必填项");
        const number = Number(input);
        if (!TOKENS.test(input) || !Number.isSafeInteger(number) || number <= 0) {
            return tr("Must be a positive whole number", "必须是正整数");
        }
        return "";
    }

    function variants(value) {
        if (Array.isArray(value)) {
            const seen = new Set();
            for (const item of value) {
                if (!item || typeof item !== "object" || Array.isArray(item) || typeof item.id !== "string" || !item.id.trim()) {
                    return tr("Each variant needs an id", "每个变体都需要 id");
                }
                if (seen.has(item.id)) return tr("Duplicate", "重复");
                seen.add(item.id);
                const settings = item.settings ?? {};
                if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
                    return tr("Variant settings must be an object", "变体设置必须是对象");
                }
            }
            return "";
        }
        if (!value || typeof value !== "object") return tr("Variants must be an object", "变体必须是一个对象");
        for (const item of Object.values(value)) {
            if (!item || typeof item !== "object" || Array.isArray(item)) {
                return tr("Variant settings must be an object", "变体设置必须是对象");
            }
        }
        return "";
    }

    function validate(f) {
        const err = { id: "", name: "", url: "", key: "" };
        const id = text(f.id);
        if (!id) err.id = tr("Required", "必填项");
        else if (!ID.test(id)) err.id = tr("Use lowercase letters, digits, - or _, starting with a letter or digit", "只能使用小写字母、数字、- 和 _，并以字母或数字开头");
        else if (!f.editing && f.existing.has(id)) err.id = tr("Provider ID already exists", "提供商 ID 已存在");
        if (!text(f.name)) err.name = tr("Required", "必填项");
        const url = text(f.url);
        if (!url) err.url = tr("Required", "必填项");
        else if (!/^https?:\/\//.test(url)) err.url = tr("Must start with http:// or https://", "必须以 http:// 或 https:// 开头");
        const apiKey = text(f.key);
        if (apiKey.startsWith("{env:") && !environment(apiKey)) err.key = tr("Use {env:NAME}", "请使用 {env:NAME}");

        const seenModels = new Set();
        const models = f.models.map((row) => {
            const item = { id: "", name: "", context: "", output: "", fields: [] };
            const modelID = text(row.id);
            if (!modelID) item.id = tr("Required", "必填项");
            else if (seenModels.has(modelID)) item.id = tr("Duplicate", "重复");
            else seenModels.add(modelID);
            if (!text(row.name)) item.name = tr("Required", "必填项");
            item.context = tokens(text(row.context));
            item.output = tokens(text(row.output));
            const seen = new Set();
            item.fields = row.fields.map((field) => {
                const out = { key: "", value: "" };
                const key = text(field.key);
                const raw = text(field.entry);
                if (!key && !raw) return out;
                if (!key) out.key = tr("Required", "必填项");
                else if (key === "name" || key === "limit") out.key = tr("Reserved", "保留字段");
                else if (key === "settings" && seen.has("options")) out.key = tr("Duplicate", "重复");
                else if (key === "options" && seen.has("settings")) out.key = tr("Duplicate", "重复");
                else if (seen.has(key)) out.key = tr("Duplicate", "重复");
                else seen.add(key);
                if (!raw) out.value = tr("Required", "必填项");
                else {
                    const parsed = json(raw);
                    if (!parsed.ok) out.value = tr("Must be valid JSON", "必须是有效 JSON");
                    else if (key === "variants") out.value = variants(parsed.value);
                    else if (key === "options" || key === "settings") {
                        if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
                            out.value = tr("Must be an object", "必须是对象");
                        }
                    } else if (key === "modalities") {
                        const allowed = ["text", "audio", "image", "video", "pdf"];
                        if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)) {
                            out.value = tr("Must be an object", "必须是对象");
                        } else if (parsed.value.input !== undefined && (!Array.isArray(parsed.value.input) || parsed.value.input.some((item) => !allowed.includes(item)))) {
                            out.value = tr("Input must list text, audio, image, video or pdf", "input 只能包含 text、audio、image、video 或 pdf");
                        } else if (parsed.value.output !== undefined && (!Array.isArray(parsed.value.output) || parsed.value.output.some((item) => !allowed.includes(item)))) {
                            out.value = tr("Output must list text, audio, image, video or pdf", "output 只能包含 text、audio、image、video 或 pdf");
                        }
                    } else if (key === "headers") {
                        if (!parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value)
                            || Object.values(parsed.value).some((item) => typeof item !== "string")) {
                            out.value = tr("Header values must be strings", "请求头值必须是字符串");
                        }
                    }
                }
                return out;
            });
            return item;
        });

        const seenHeaders = new Set();
        const headers = f.headers.map((row) => {
            const out = { key: "", value: "" };
            const key = text(row.key);
            const value = text(row.entry);
            if (!key && !value) return out;
            if (!key) out.key = tr("Required", "必填项");
            else if (seenHeaders.has(key.toLowerCase())) out.key = tr("Duplicate", "重复");
            else seenHeaders.add(key.toLowerCase());
            if (!value) out.value = tr("Required", "必填项");
            return out;
        });

        const ok = !err.id && !err.name && !err.url && !err.key
            && models.every((item) => !item.id && !item.name && !item.context && !item.output && item.fields.every((field) => !field.key && !field.value))
            && headers.every((item) => !item.key && !item.value);
        return { ok, err, models, headers };
    }

    function environment(input) {
        const match = input.match(/^\{env:([^}]+)\}$/);
        return match ? match[1].trim() : "";
    }

    // Write the dialog back as the legacy `provider.<id>` entry that v2.6.4 migrates on load:
    // `npm`, `options` (baseURL/apiKey/headers), model `options`/`modalities`, and variants as an
    // object. Never write normalized `settings` or an array of variants here.
    function config(f) {
        const apiKey = text(f.key);
        const env = environment(apiKey);
        const options = { baseURL: text(f.url) };
        if (!env && apiKey) options.apiKey = apiKey;
        const headers = {};
        for (const row of f.headers) {
            const key = text(row.key);
            const value = text(row.entry);
            if (key && value) headers[key] = value;
        }
        if (Object.keys(headers).length) options.headers = headers;
        const models = {};
        for (const row of f.models) {
            const modelID = text(row.id);
            const entry = { name: text(row.name), limit: { context: Number(text(row.context)), output: Number(text(row.output)) } };
            for (const field of row.fields) {
                const key = text(field.key);
                const raw = text(field.entry);
                if (!key || !raw) continue;
                let value = JSON.parse(raw);
                if (key === "variants" && Array.isArray(value)) {
                    value = Object.fromEntries(value.map((variant) => {
                        const settings = variant.settings ?? Object.fromEntries(Object.entries(variant).filter(([name]) => name !== "id"));
                        return [variant.id, settings];
                    }));
                }
                if (key === "name" || key === "limit") continue;
                const target = key === "settings" ? "options" : key;
                if (target === "options" && entry.options !== undefined) {
                    throw Error(tr("Use one of options or settings", "options 和 settings 只能填写一个"));
                }
                entry[target] = value;
            }
            models[modelID] = entry;
        }
        return { npm: packages[f.protocol], name: text(f.name), ...(env && { env: [env] }), options, models };
    }

    async function save(f) {
        if (state !== f || f.submit.phase === "saving") return;
        f.submit = { phase: validate(f).ok ? "saving" : "invalid" };
        signal.Fire();
        if (f.submit.phase === "invalid") return;
        const id = text(f.id);
        try {
            const entry = config(f);
            const res = await server.RequestAsync("PATCH", "/api/experimental/config", { provider: { [id]: entry } });
            if (state !== f) return;
            if (!res.ok) throw Error(res.error || String(res.status));
            const check = await server.RequestAsync("GET", "/api/config");
            if (state !== f) return;
            if (!check.ok) throw Error(check.error || String(check.status));
            const present = (check.json?.data ?? check.json ?? []).some((doc) => doc.type === "document" && doc.info?.providers?.[id]);
            if (!present) {
                throw Error(tr("The config was written, but the server rejected this provider. Check the fields.", "配置已写入，但服务端拒绝了该提供商，请检查填写内容。"));
            }
            dismiss();
            toast.Success(tr("Provider saved", "提供商已保存"), text(f.name));
        } catch (e) {
            if (state !== f) return;
            f.submit = { phase: "failed", error: String(e) };
            signal.Fire();
        }
    }

    function render(f) {
        const label = (content, key) => ui.text(content, { key, size: 13, weight: "medium", color: "text-weak" });
        const note = (content, key) => ui.text(content, { key, size: 12, weight: "regular", lineHeight: 16, color: "text-faint", wrap: true });
        const error = (content, key) => ui.text(content, { key, size: 12, weight: "regular", lineHeight: 16, color: "status-danger", wrap: true });
        const icon = (key, glyph, content, onPress, extra = {}) => ui.iconButton({
            key,
            icon: glyph,
            label: content,
            variant: "ghost",
            size: "small",
            disabled: extra.disabled ?? false,
            ...(extra.mt == null ? {} : { mt: extra.mt }),
            onPress: () => {
                onPress();
                signal.Fire();
            },
        });
        const api = f.protocol === "anthropic" || f.command === "anthropic" ? "Anthropic" : "OpenAI";
        const title = f.command.startsWith("edit:")
            ? tr("Custom provider", "自定义提供商")
            : tr(`Custom ${api} provider`, `自定义 ${api} 提供商`);
        const header = ui.row({ key: "header", w: "full", h: 46, px: 14, align: "center", gap: 8 }, [
            icon("back", "arrow-left", tr("Back", "返回"), dismiss),
            ui.icon("providers", { size: 16, color: "icon-weak" }),
            ui.text(title, { key: "title", grow: 1, size: 13, weight: "semibold", color: "text-strong" }),
            icon("close", "close", tr("Close", "关闭"), dismiss),
        ]);
        if (f.phase === "loading") {
            return ui.col({ w: "full", h: "full" }, [
                header,
                ui.col({ key: "loading", w: "full", grow: 1, align: "center", justify: "center", gap: 12 }, [
                    ui.loader({ size: 18 }),
                    label(tr("Loading...", "加载中…"), "loading-label"),
                ]),
            ]);
        }
        if (f.phase === "failed") {
            return ui.col({ w: "full", h: "full" }, [
                header,
                ui.col({ key: "failed", w: "full", px: 28, py: 24, gap: 12 }, [
                    error(f.error, "failed-error"),
                    ui.row({ w: "full", justify: "end", gap: 8 }, [
                        ui.button({ key: "retry", text: tr("Retry", "重试"), variant: "neutral", onPress: () => open(f.command) }),
                        ui.button({ key: "cancel", text: tr("Cancel", "取消"), variant: "ghost", onPress: dismiss }),
                    ]),
                ]),
            ]);
        }

        const disabled = f.submit.phase === "saving";
        const checked = f.submit.phase === "invalid" || f.submit.phase === "failed" ? validate(f) : null;
        const action = (button) => ui.row({ w: "full", justify: "start" }, [button]);

        const field = (key, edit, name, placeholder, options = {}) => {
            const message = checked?.err[key] || "";
            return ui.col({ key: `${key}-field`, w: "full", gap: 6 }, [
                label(name, `${key}-label`),
                ui.field({
                    key,
                    editor: edit,
                    label: name,
                    placeholder,
                    size: "large",
                    invalid: !!message,
                    disabled: disabled || options.disabled,
                    secure: options.secure,
                    readOnly: options.readOnly,
                    w: "full",
                    dir: options.dir || "ltr",
                }),
                ...(options.note ? [note(options.note, `${key}-note`)] : []),
                ...(message ? [error(message, `${key}-error`)] : []),
            ]);
        };

        const inline = (key, edit, placeholder, message, grow, options = {}) => ui.col({ key: `${key}-field`, grow, shrink: grow > 0, minW: 0, gap: 4 }, [
            ui.field({
                key,
                editor: edit,
                label: placeholder,
                placeholder,
                size: "large",
                invalid: !!message,
                disabled,
                secure: options.secure,
                w: "full",
                dir: options.dir || "ltr",
            }),
            ...(message ? [error(message, `${key}-error`)] : []),
        ]);

        const pairs = (rows, issues, jsonMode, remove) => rows.map((row, index) => {
            const issue = issues?.[index] || { key: "", value: "" };
            return ui.row({ key: `pair-${row.uid}`, w: "full", align: "start", gap: 8 }, [
                inline(`k${row.uid}`, row.key, jsonMode ? "options" : "Header-Name", issue.key, 1),
                inline(`v${row.uid}`, row.entry, jsonMode ? "{}" : "value", issue.value, jsonMode ? 2 : 1),
                icon(`remove-${row.uid}`, "trash", remove.label, () => remove.run(index), { disabled: remove.disabled, mt: 4 }),
            ]);
        });

        const models = f.models.map((row, index) => {
            const issue = checked?.models[index];
            const details = row.expanded
                ? [ui.col({ key: `details-${row.uid}`, w: "full", gap: 12, pad: 12, border: "border-base", borderWidth: 1, radius: 6 }, [
                    label(tr("Token limits", "Token 限制"), `limits-${row.uid}`),
                    ui.row({ w: "full", align: "start", gap: 8 }, [
                        inline(`c${row.uid}`, row.context, tr("Context", "上下文"), issue?.context || "", 1),
                        inline(`o${row.uid}`, row.output, tr("Output", "输出"), issue?.output || "", 1),
                    ]),
                    label(tr("Model properties", "模型属性"), `properties-${row.uid}`),
                    ...pairs(row.fields, issue?.fields, true, {
                        label: tr("Delete property", "删除属性"),
                        run: (index) => row.fields.splice(index, 1),
                        disabled,
                    }),
                    action(ui.button({
                        key: `add-property-${row.uid}`,
                        text: tr("+ Add property", "+ 添加属性"),
                        size: "small",
                        variant: "ghost",
                        disabled,
                        onPress: () => {
                            row.fields.push(pair());
                            signal.Fire();
                        },
                    })),
                ])]
                : [];
            return ui.row({ key: `model-${row.uid}`, w: "full", align: "start", gap: 8 }, [
                icon(`expand-${row.uid}`, row.expanded ? "chevron-down" : "chevron-right", tr("Model options", "模型选项"), () => {
                    row.expanded = !row.expanded;
                }, { disabled, mt: 4 }),
                ui.col({ grow: 1, shrink: true, minW: 0, gap: 8 }, [
                    ui.row({ w: "full", align: "start", gap: 8 }, [
                        inline(`id${row.uid}`, row.id, "model-id", issue?.id || "", 1),
                        inline(`name${row.uid}`, row.name, tr("Display name", "显示名称"), issue?.name || "", 1, { dir: "auto" }),
                    ]),
                    ...details,
                ]),
                icon(`delete-${row.uid}`, "trash", tr("Delete model", "删除模型"), () => {
                    f.models.splice(index, 1);
                }, { disabled: f.models.length === 1 || disabled, mt: 4 }),
            ]);
        });

        const addModel = ui.button({
            key: "add-model",
            text: tr("+ Add model", "+ 添加模型"),
            size: "small",
            variant: "ghost",
            disabled,
            onPress: () => {
                f.models.push(model(f.protocol));
                signal.Fire();
            },
        });

        const addHeader = ui.button({
            key: "add-header",
            text: tr("+ Add header", "+ 添加请求头"),
            size: "small",
            variant: "ghost",
            disabled,
            onPress: () => {
                f.headers.push(pair());
                signal.Fire();
            },
        });

        const body = [
            field("provider-id", f.id, tr("Provider ID", "提供商 ID"), "myprovider", {
                disabled: f.editing,
                note: tr("Lowercase letters, digits, - and _.", "小写字母、数字、- 和 _。"),
            }),
            field("name", f.name, tr("Display name", "显示名称"), tr("My AI Provider", "我的 AI 提供商"), { dir: "auto" }),
            field("url", f.url, tr("Base URL", "基础 URL"), "https://api.myprovider.com/v1"),
            field("key", f.key, tr("API key", "API 密钥"), "API Key / {env:NAME}", {
                secure: true,
                note: tr("Optional when using headers for authentication.", "可选。如果你通过请求头管理认证，可留空。"),
            }),
        ];
        if (f.protocol !== "anthropic") {
            body.push(ui.col({ key: "protocol-field", w: "full", gap: 6 }, [
                label(tr("Protocol", "协议格式"), "protocol-label"),
                protocolTrigger(f, disabled),
            ]));
        }
        body.push(
            label(tr("Models", "模型"), "models-label"),
            ...models,
            action(addModel),
            label(tr("Headers (optional)", "请求头（可选）"), "headers-label"),
            ...pairs(f.headers, checked?.headers, false, {
                label: tr("Delete header", "删除请求头"),
                run: (index) => f.headers.splice(index, 1),
                disabled: disabled || f.headers.length === 1,
            }),
            action(addHeader),
        );
        if (f.submit.phase === "failed") body.push(error(f.submit.error, "server-error"));
        body.push(ui.row({ key: "actions", w: "full", justify: "end", gap: 8, pt: 4 }, [
            ui.button({ key: "cancel", text: tr("Cancel", "取消"), variant: "neutral", disabled, onPress: dismiss }),
            ui.button({
                key: "submit",
                text: disabled ? tr("Saving...", "保存中…") : tr("Submit", "提交"),
                variant: "contrast",
                loading: disabled,
                disabled,
                onPress: () => save(f),
            }),
        ]));

        return ui.col({ w: "full", h: "full" }, [
            header,
            ui.col({ key: "form", w: "full", grow: 1, shrink: true, minH: 0, scrollY: true }, [
                ui.col({ w: "full", px: 28, pt: 8, pb: 24, gap: 18 }, body),
            ]),
        ]);
    }

    ctx.AddCommand({ id: "configure", title: tr("Custom provider", "自定义提供商"), run: input => open(input || "openai") });
    ctx.AddPopover({
        id: PROTOCOL_POPOVER,
        title: tr("Protocol", "协议格式"),
        render: protocolMenu,
    });
    ctx.AddDialog({
        id: "main",
        title: tr("Custom provider", "自定义提供商"),
        size: "large",
        render: () => {
            signal.Version();
            return state ? render(state) : null;
        },
        onDismiss: reset,
    });
});
