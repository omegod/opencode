const ui = require("@opencode/ui");

function menu(t, apps, open, disable) {
    return ui.col({ key: "menu", pad: 8, gap: 10, w: "full" }, [
        apps.length > 0 && ui.col({ key: "apps", maxH: 180, scrollY: true, gap: 6, w: "full" }, apps.map((app) =>
            ui.row({ key: app.appId, align: "center", gap: 8, w: "full" }, [
                app.icon ? ui.image({ src: app.icon, w: 20, h: 20 }) : ui.icon("monitor", { size: 16 }),
                ui.text(app.appName, { size: 13, dir: "auto", grow: 1, shrink: true }),
                ui.text(t(app.status), { size: 12, color: "text-weak" }),
            ]))),
        ui.row({ key: "actions", gap: 8, wrap: true }, [
            ui.button({ key: "settings", size: "small", text: t("settings"), onPress: open }),
            ui.button({ key: "disconnect", size: "small", text: t("disconnect"), variant: "danger", onPress: disable }),
        ]),
    ]);
}

function settings(t, state, prefs, local, enable, change, request) {
    const busy = state.kind === "connecting" || state.kind === "updating";
    const toggle = (key, description, checked, onChange) => ui.settingsRow(
        { id: `cua-${key}`, title: t(key), description: t(description) },
        ui.switch({ key, label: t(key), checked, disabled: busy || !local, onChange: (event) => onChange(event.checked === true) }));
    const groups = [ui.settingsList({ key: "preferences", title: t("preferences") }, [
        toggle("enable", !local ? "local" : state.kind === "connecting" ? "connecting" : "enableHelp", state.kind !== "off", enable),
        toggle("preview", "previewHelp", prefs.preview !== false, (value) => change("preview", value)),
        toggle("animations", "animationsHelp", prefs.animations !== false, (value) => change("animations", value)),
    ]), ui.settingsList({ key: "execution", title: t("execution") }, [
        toggle("systemInput", "systemInputHelp", prefs.systemInput === true, (value) => change("systemInput", value)),
        toggle("ptc", "ptcHelp", prefs.ptc === true, (value) => change("ptc", value)),
        toggle("delegation", "delegationHelp", prefs.delegation === true, (value) => change("delegation", value)),
    ]), ui.text(t("reconnect"), { key: "reconnect", size: 12, color: "text-weak", wrap: true })];
    const status = state.status;
    if (status && local) {
        const action = (key, text, input) => ui.button({ key, text: t(text), disabled: busy, onPress: () => request(input) });
        const owner = status.launchApplication;
        const permissions = ["accessibility", "screenRecording"].map((permission) => ui.settingsRow(
            { id: `cua-${permission}`, title: t(permission), description: status[permission] ? t("granted") : owner && owner.name },
            ui.row({ key: permission, gap: 8 }, [
                !status[permission] && action("grant", "grant", { method: "permission", permission }),
                action("open", "settings", { method: "openSettings", permission }),
            ])));
        permissions.push(ui.settingsRow({ id: "cua-status", title: owner ? owner.name : t("permissions"), description: owner && owner.path },
            ui.row({ key: "owner", gap: 8 }, [owner && owner.icon && ui.image({ src: owner.icon, w: 24, h: 24 }), action("refresh", "refresh", { method: "status" })])));
        groups.push(ui.settingsList({ key: "permissions", title: t("permissions") }, permissions));
        function apps(key, entries, method) {
            if (!entries.length) return;
            groups.push(ui.settingsList({ key, title: t(key) }, entries.map((app) => ui.settingsRow(
                { id: `cua-${app.id}`, title: app.name, description: app.executablePath },
                ui.row({ key: app.id, gap: 8 }, [app.icon && ui.image({ src: app.icon, w: 24, h: 24 }), action(method, method, { method, appID: app.id })])))));
        }
        apps("allowed", status.allowedApps, "revoke");
        apps("blocked", status.blockedApps, "retry");
    }
    return ui.col({ key: "cua", gap: 16, w: "full" }, groups);
}

function approval(t, card, hold, remember, answer) {
    const q = card.question;
    const subject = q.intent && q.intent.subject;
    const first = q.id === "cua-first-use";
    const app = q.id === "cua-app-access";
    const disabled = card.kind === "answering";
    const title = first ? t("first") : app && subject ? t("app", { app: subject.name }) : app ? q.question : t("system");
    const actions = [];
    if (app && q.options.some((o) => o.label === "Always allow")) {
        actions.push(ui.checkbox({ key: "remember", text: t("remember"), checked: card.remember, disabled, onChange: (e) => remember(e.checked === true) }));
    }
    if (card.kind === "countdown") actions.push(ui.text(t("timeout", { seconds: card.seconds }), { size: 12, color: "text-weak" }));
    if (!first) actions.push(ui.button({ key: "deny", disabled, text: t(card.remember ? "alwaysDeny" : "deny"), onPress: () => answer(card.remember ? "Always deny" : "Deny") }));
    actions.push(ui.button({ key: "approve", variant: "primary", disabled, text: t(first ? "ack" : card.remember ? "alwaysAllow" : "allow"),
        onPress: () => answer(card.remember ? "Always allow" : q.options[0].label) }));
    return ui.col({ key: card.key, w: "full", pad: 12, gap: 8, radius: 12, fill: "surface-1", onHover: hold }, [
        ui.row({ key: "title", gap: 8 }, [
            subject && subject.icon && ui.image({ src: subject.icon, w: 24, h: 24 }),
            ui.text(title, { size: 14, weight: "medium", lineHeight: 20, wrap: true, dir: "auto" }, { shrink: true }),
        ]),
        ui.text(t(first ? "intro" : app ? "risk" : "interruption"), { size: 13, lineHeight: 19, color: "text-chrome", wrap: true }),
        ui.row({ key: "actions", gap: 8, wrap: true }, actions),
    ]);
}

module.exports = { settings, approval, menu };
