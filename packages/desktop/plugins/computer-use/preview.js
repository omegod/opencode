const ui = require("@opencode/ui");
const geometry = require("./geometry");
const pointer = require("./pointer");

const idle = { kind: "idle" };
const empty = { windows: [], panels: [], gesture: idle, display: { kind: "empty", key: "" } };

// Request new native dimensions only at a change of membership or size. Moving
// a panel and animating its pointer never send network or capture requests.
function mount(state, retry) {
    const views = [];
    for (const w of state.windows) {
        if (!w.rx) continue;
        const panel = state.panels.find((p) => p.id === w.id);
        if (!panel) continue;
        const rect = geometry.drawn(panel, state.bounds);
        views.push({ rx: w.rx, edge: Math.ceil(Math.max(rect.width, rect.height)) });
    }
    const key = views.map((v) => `${v.rx}:${v.edge}`).join(",");
    if (key === state.display.key && !retry) return [state, []];
    const display = { kind: "mounting", key };
    return [{ ...state, display }, [{ kind: "mount", views, display }]];
}

function step(state, event) {
    if (event.type === "reset") return [empty, []];
    if (event.type === "windows" || event.type === "bounds") {
        const windows = event.windows || state.windows;
        const bounds = event.bounds || state.bounds;
        if (!bounds) return [{ ...state, windows }, []];
        const panels = geometry.sync(state.panels, windows, bounds);
        const gesture = panels.some((p) => p.id === state.gesture.id) ? state.gesture : idle;
        return mount({ ...state, windows, bounds, panels, gesture });
    }
    if (event.type === "mounted" && event.display === state.display) {
        const key = state.display.key;
        return [{ ...state, display: { kind: !event.ok ? "failed" : key ? "showing" : "empty", key } }, []];
    }
    if (event.type === "retryDisplay") return mount(state, true);
    if (event.type === "blur") return [{ ...state, gesture: idle }, []];
    if (event.type !== "drag") return [state, []];
    const panel = state.panels.find((p) => p.id === event.id);
    if (!panel) return [state, []];
    const e = event.drag;
    if (e.phase === "down") {
        const gesture = { kind: "dragging", id: panel.id, corner: event.corner,
            start: geometry.drawn(panel, state.bounds), bounds: state.bounds };
        return [{ ...state, panels: [...state.panels.filter((p) => p !== panel), panel], gesture }, []];
    }
    if (state.gesture.id !== panel.id) return [state, []];
    if (e.cancelled) return [{ ...state, gesture: idle }, []];
    const result = geometry.drag(state.gesture, e.dx, e.dy, panel.ratio, event.reduced);
    if (e.phase === "move") return [{ ...state, gesture: { ...state.gesture, drawn: result.drawn } }, []];
    if (!e.dx && !e.dy) return [{ ...state, gesture: idle }, []];
    const panels = state.panels.map((p) => p === panel ? { ...panel, arrangement: "manual", rect: result.kept } : p);
    return mount({ ...state, panels, gesture: idle });
}

function create(ctx, t, current, send) {
    const System = ctx.GetService("System");
    const Layout = ctx.GetService("Layout");
    const App = ctx.GetService("App");
    const signal = ctx.CreateSignal();
    let state = empty;
    let animation = null;

    function frame() {
        animation = null;
        signal.Fire();
        if (state.windows.some((w) => w.pointer && pointer.until(w.pointer.data) > System.Now())) {
            animation = task.delay(1 / 30, frame);
        }
    }

    function dispatch(event) {
        const [next, effects] = step(state, event);
        if (state === next) return;
        state = next;
        if (animation != null) task.cancel(animation);
        frame();
        for (const effect of effects) request({ kind: effect.kind, views: effect.views }, effect.display);
    }

    function request(input, display) {
        const target = current();
        task.spawn(async () => {
            if (!target || target !== current()) return;
            const result = await send(target, "preview", input).catch(() => null);
            if (target !== current()) return;
            const body = result && result.ok && result.json;
            const ok = !!(body && (body.output || (body.data && body.data.output)));
            if (display) dispatch({ type: "mounted", display, ok });
            else if (!ok) ctx.GetService("Toast").Error(t("preview"), t("previewFailed"));
        });
    }

    function draw(panel) {
        const w = state.windows.find((item) => item.id === panel.id);
        const dragging = panel.id === state.gesture.id;
        const rect = (dragging && state.gesture.drawn) || geometry.drawn(panel, state.bounds);
        const label = w.window ? [w.window.appName, w.window.title].filter(Boolean).join(" · ") : t("preview");
        const move = (corner) => (drag) => dispatch({ type: "drag", id: panel.id, corner, drag, reduced: App.ReducedMotion() });
        const displayError = w.displayError || (w.rx && state.display.kind === "failed");
        const permission = w.failure === "screen-recording-required";
        const failed = displayError || w.status === "failed";
        const streaming = !failed && w.status === "streaming";
        const retry = () => displayError ? dispatch({ type: "retryDisplay" }) : request({ kind: "retry", cast: w.id });
        return ui.box({ key: w.id, w: rect.width, h: rect.height, pin: { left: rect.x, top: rect.y },
            label, role: "group", hoverGroup: true, radius: 12, shadow: "floating", fill: "surface-2", outline: "border-base",
            layout: !dragging && !App.ReducedMotion(), dir: "ltr" }, [
            ui.box({ key: "picture", w: "full", h: "full", align: "center", justify: "center", clip: 12,
                cursor: dragging ? "grabbing" : "grab", onDrag: move(null) }, [
                streaming && ui.surface({ key: w.rx, src: `cua-preview:${w.rx}`, w: "full", h: "full", label }),
                streaming && w.pointer && pointer.draw(w, rect, System.Now()),
                !failed && w.status === "starting" && ui.box({ key: "waiting", loop: App.ReducedMotion() ? undefined : "spin:1" }, [ui.icon("refresh", { size: 22 })]),
                failed && ui.col({ key: "error", gap: 8, px: 20, align: "center", role: "alert" }, [
                    ui.text(t(permission ? "previewPermission" : "previewFailed"), { wrap: true, size: 13, lineHeight: 20 }),
                    ui.row({ gap: 8, wrap: true }, [
                        permission && ui.button({ key: "settings", size: "small", text: t("settings"), onPress: () => Layout.OpenSettings("computer-use") }),
                        ui.button({ key: "retry", size: "small", text: t("previewRetry"), onPress: retry }),
                    ]),
                ]),
                streaming && ui.box({ key: "caption", pin: { bottom: 0, left: 0, right: 0 }, px: 24, py: 6, revealOnHover: true, fill: "surface-1" }, [
                    ui.text(w.active ? `${label} · ${t("running")}` : label, { size: 12, lineHeight: 18, dir: "auto", shrink: true }),
                ]),
            ]),
            ...["nw", "ne", "sw", "se"].map((corner) => ui.box({ key: corner, w: 16, h: 16,
                pin: { [corner[0] === "n" ? "top" : "bottom"]: 0, [corner[1] === "w" ? "left" : "right"]: 0 },
                cursor: corner === "nw" || corner === "se" ? "nwse-resize" : "nesw-resize", onDrag: move(corner) })),
            ui.box({ key: "close", pin: { right: 10, top: 10 }, revealOnHover: true, radius: 13, fill: "surface-1", shadow: "raised" }, [
                ui.iconButton({ icon: "close", label: t("previewClose", { name: label }), w: 26, h: 26, size: "small",
                    onPress: () => request({ kind: "dismiss", cast: w.id }) }),
            ]),
        ]);
    }

    ctx.FocusChanged.Connect((focused) => { if (!focused && state.gesture.kind !== "idle") dispatch({ type: "blur" }); });
    ctx.AddSlot({
        at: "window.overlay", id: "preview",
        render(v, props) {
            const version = signal.Version();
            const target = current();
            if (!target || target.sessionID !== props.sessionId || !state.windows.length || !props.width || !props.height) return null;
            if (!state.bounds || state.bounds.width !== props.width || state.bounds.height !== props.height) {
                task.defer(() => {
                    if (target === current()) dispatch({ type: "bounds", bounds: { width: props.width, height: props.height, top: 40 } });
                });
            }
            if (!state.panels.length) return null;
            return v.Memo("cua-preview", `${version}:${props.width}:${props.height}:${App.Locale()}`, () =>
                ui.box({ key: "previews", w: props.width, h: props.height, dir: "ltr" }, state.panels.map(draw)));
        },
    });
    return dispatch;
}

module.exports = { create };
