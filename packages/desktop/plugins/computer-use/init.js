const plugin = require("@opencode/plugin");
const machine = require("./machine");
const view = require("./view");
const preview = require("./preview");

module.exports = plugin.defineWindow((ctx) => {
    const App = ctx.GetService("App");
    const Server = ctx.GetService("Server");
    const Sessions = ctx.GetService("Sessions");
    const Composer = ctx.GetService("Composer");
    const System = ctx.GetService("System");
    const I18n = ctx.GetService("I18n");
    const Toast = ctx.GetService("Toast");
    const Layout = ctx.GetService("Layout");
    const Popover = ctx.GetService("Popover");
    const store = ctx.GetService("Store").Value("preferences", {
        systemInput: false, animations: true, preview: true, ptc: false, delegation: false,
    });
    const changed = ctx.CreateSignal();
    const t = (key, variables) => I18n.T(key, variables);
    const rpc = "experimental.computer-use";
    let state = machine.off;
    let timer = null;
    let tick = null;
    let latest = null;
    let focus = Composer.Focused() ? "focused" : "unknown";
    const previews = preview.create(ctx, t, () => state.status && state.target, send);

    function display() {
        const prefs = store.Get();
        return { animations: prefs.animations !== false && !App.ReducedMotion(), preview: prefs.preview !== false };
    }

    function current() {
        const session = Sessions.Routed();
        if (!session || !session.id || session.parentId || session.serverId !== "local" || !Server.IsLocal()) return null;
        return session;
    }

    function send(target, method, input) {
        return Server.RpcAsync(rpc, method, { sessionID: target.sessionID, connectionID: target.connectionID, ...input },
            { server: "local", directory: target.directory, timeout: method === "connect" ? 40 : 15 });
    }

    function schedule(target) {
        if (timer != null) task.cancel(timer);
        timer = task.delay(15, () => {
            timer = null;
            if (state.target === target) run({ target, method: "sync" });
        });
    }

    function run(effect) {
        const target = effect.target;
        if (effect.method === "error") return Toast.Error(t("failed"), effect.message || t("unavailable"));
        if (effect.method === "schedule") return schedule(target);
        if (effect.method === "retry") {
            timer = task.delay(effect.delay, () => {
                timer = null;
                if (state.target === target) run({ method: "connect", target, input: effect.input });
            });
            return;
        }
        if (effect.method === "sync") latest = effect;
        task.spawn(async () => {
            let res;
            try {
                res = await send(target, effect.method === "sync" ? "renew" : effect.method, effect.input || {});
            } catch (error) {
                res = { ok: false, error: String(error) };
            }
            if (effect.method === "disconnect") return;
            if (state.target !== target) {
                if (effect.method === "connect" && res && res.ok) run({ target, method: "disconnect" });
                return;
            }
            if (effect.method === "sync" && latest !== effect) return;
            const body = res && res.json;
            if (effect.method === "connect" && body && body.type === "rpc.unavailable") {
                dispatch({ type: "loading", target, input: effect.input });
                return;
            }
            const payload = body && body.output !== undefined ? body : body && body.data;
            const data = payload && payload.output;
            if (!res || !res.ok || data == null) {
                dispatch({ type: "failed", target, message: (body && body.message) || (res && res.error) });
                return;
            }
            if (effect.method === "sync") {
                dispatch({ type: "snapshot", target, data, now: System.Now(), attended: focus === "focused" || (focus === "unknown" && Composer.Focused()) });
            } else if (effect.method === "connect" || effect.method === "settings") {
                dispatch({ type: effect.method === "connect" ? "connected" : "updated", target, status: data });
            } else if (effect.method === "answer" || !data) {
                run({ method: "sync", target });
            }
        });
    }

    function dispatch(event) {
        const [next, effects] = machine.step(state, event);
        if (next !== state) {
            state = next;
            if (!state.status) previews({ type: "reset" });
            if (event.type === "snapshot") previews({ type: "windows", windows: event.data.previews || [] });
            if ((state.kind === "off" || state.kind === "connecting") && timer != null) {
                task.cancel(timer);
                timer = null;
            }
            if (tick != null) task.cancel(tick);
            tick = null;
            if (state.card && state.card.kind === "countdown" && state.card.seconds > 0) {
                tick = task.delay(1, () => {
                    tick = null;
                    dispatch({ type: "tick", target: event.target, now: System.Now() });
                });
            }
            changed.Fire();
        }
        for (const effect of effects) run(effect);
    }

    function disable() {
        if (state.target) dispatch({ type: "disable", target: state.target });
    }

    function enable(on) {
        const session = current();
        if (!on || !session) return disable();
        const preferences = store.Get();
        dispatch({
            type: "enable",
            target: { sessionID: session.id, directory: session.directory, connectionID: System.RandomId() },
            preferences: {
                locale: App.Locale(), ...display(), systemInput: preferences.systemInput === true,
                ptc: preferences.ptc === true, delegation: preferences.delegation === true,
            },
        });
    }

    function hold() {
        if (state.card && state.card.kind === "countdown") dispatch({ type: "hold", target: state.target });
    }

    ctx.Disposing.Connect(disable);
    ctx.FocusChanged.Connect((focused) => {
        focus = focused ? "focused" : "blurred";
        if (focused) hold();
    });
    Composer.FocusChanged.Connect((focused) => { if (focused && focus !== "blurred") hold(); });
    Sessions.RoutedChanged.Connect(() => {
        const session = current();
        if (state.target && (!session || session.id !== state.target.sessionID || session.directory !== state.target.directory)) disable();
        changed.Fire();
    });
    Server.Connected.Connect((up) => { if (!up) disable(); });
    Server.OnEvent("rpc.experimental.computer-use.changed", { server: "local" }).Connect((event) => {
        const data = event.data && (event.data.data || event.data);
        if (state.status && data && state.target.sessionID === data.sessionID) run({ method: "sync", target: state.target });
    });

    ctx.AddCommand({
        id: "toggle", title: t("title"), description: t("description"), keywords: "computer use cua macOS", section: "session",
        requiresSession: true, hidden: () => !current(), run: () => { enable(state.kind === "off"); },
    });
    ctx.AddMenuItem({
        id: "connect", menu: "composer.add", title: t("title"), icon: "monitor",
        when: () => !!current() && state.kind === "off", run: () => enable(true),
    });
    ctx.AddComposerPill({
        id: "computer-use",
        show(props) {
            if (!state.target || props.sessionId !== state.target.sessionID) return null;
            const active = (state.apps || []).find((app) => app.status === "running");
            const label = state.kind === "connecting" ? t("connecting") : active ? `${t("title")} · ${active.appName}` : t("title");
            return { label, icon: "monitor", tone: "accent" };
        },
        renderMenu(v, props) {
            if (!state.target || props.sessionId !== state.target.sessionID) return null;
            return v.Memo("cua-menu", `${changed.Version()}:${I18n.Locale().id}`, () => view.menu(t, state.apps || [],
                () => {
                    Popover.Close();
                    if (state.kind === "ready") dispatch({ type: "settings", target: state.target, input: { method: "status" } });
                    Layout.OpenSettings("computer-use");
                },
                () => { Popover.Close(); disable(); }));
        },
    });
    ctx.AddSlot({
        id: "approval", at: "composer.before",
        render(v, props) {
            const card = state.card;
            const target = state.target;
            if (!card || card.kind === "empty" || props.sessionId !== target.sessionID) return null;
            return view.approval(t, card, hold,
                (value) => dispatch({ type: "remember", target, value }),
                (label) => dispatch({ type: "answer", target, key: card.key, label }));
        },
    });
    ctx.AddSettingsPage({
        id: "computer-use", title: t("title"), icon: "monitor", description: t("description"),
        entries: ["enable", "accessibility", "screenRecording", "preview", "animations", "systemInput", "ptc", "delegation"]
            .map((key) => ({ id: `cua-${key}`, title: t(key) })),
        render(v) {
            const target = state.target;
            const session = current();
            return v.Memo("cua-settings", `${changed.Version()}:${session && session.id}:${I18n.Locale().id}`, () =>
                view.settings(t, state, store.Get(), !!session, enable,
                    (key, checked) => {
                        store.Set({ ...store.Get(), [key]: checked });
                        changed.Fire();
                        if (!target || target !== state.target) return;
                        if (key !== "animations" && key !== "preview") return enable(true);
                        dispatch({ type: "settings", target, input: { method: "display", ...display() } });
                    },
                    (input) => dispatch({ type: "settings", target, input: { locale: I18n.Locale().id, ...input } })));
        },
    });
});
