//! One persistent CUA program, with DSH's ordered subcalls. The normal tool gallery owns inspected images.
use opencode_i18n::t;
use rune::{El, col, icon, row, text};
use rune_theme_opencode::icons;
use serde_json::Value;

use super::{
    Call, Ctx, Display, Phase, Press, Trigger, body, console, disclosure, output, sub_key, trigger,
    trigger_inner,
};
use crate::TimelineHost;
use crate::palette::Pal;
use crate::style::UI;

pub(super) fn view<S: TimelineHost>(s: &S, p: &Pal, cx: Ctx, c: &Call) -> El {
    let d = Display::of(s, cx, c, true);
    let metadata = c.payload.metadata();
    let actions = metadata["actions"]
        .as_array()
        .map_or(&[][..], Vec::as_slice);
    let tag = match d.phase {
        Phase::Stopped | Phase::Errored if c.is_stopped() || d.phase == Phase::Stopped => {
            Some((t!("ui.timeline.event.stopped").to_owned(), false))
        }
        Phase::Errored => Some((t!("ui.toolErrorCard.failed").to_owned(), true)),
        _ => None,
    };
    let title = t!("rune.session.computerUse");
    let summary = Trigger {
        title: title.into(),
        compact: true,
        subtitle: c.summary().input.description().map(str::trim).filter(|s| !s.is_empty())
            .or_else(|| actions.last()?.get("title")?.as_str()).map(str::to_owned),
        matches: (!actions.is_empty())
            .then(|| opencode_i18n::plural!("ui.tool.execute.calls", actions.len())),
        tag,
        ..Default::default()
    };
    let line = trigger(
        s,
        p,
        cx,
        c,
        d,
        summary,
        Press::Toggle(super::key(c.id)),
        None,
    );
    disclosure(s, line, d, || {
        let mut list = col().key("program").w_full().gap(6.0);
        if let Some(code) = c.payload.input()["code"].as_str() {
            list = list.child(section(
                s,
                p,
                c,
                0,
                t!("ui.tool.execute.code"),
                None,
                || code.to_owned(),
            ));
        }
        for (i, action) in actions.iter().enumerate() {
            let name = action["title"]
                .as_str()
                .or_else(|| action["method"].as_str())
                .unwrap_or(title);
            list = list.child(section(s, p, c, i + 1, name, Some((action, d)), || {
                let mut raw = serde_json::to_string_pretty(&action["params"]).unwrap_or_default();
                if let Some(error) = action["error"].as_str() {
                    raw.push('\n');
                    raw.push_str(error);
                }
                raw
            }));
        }
        let out = output(c);
        if !out.is_empty() {
            list = list
                .child(
                    text(t!("ui.tool.execute.output"))
                        .key("label")
                        .font(UI)
                        .color(p.muted),
                )
                .child(console::capped(console::output_view::<S>(
                    p, cx.session, c.id, &out, true,
                )));
        }
        if d.phase == Phase::Errored
            && let Some(message) = c.summary().error()
        {
            list = list.child(
                text(message.to_owned())
                    .key("error")
                    .font(UI)
                    .color(p.danger)
                    .wrap_anywhere(),
            );
        }
        body(list, true, 4.0)
    })
}

fn section<S: TimelineHost>(
    s: &S,
    p: &Pal,
    c: &Call,
    n: usize,
    name: &str,
    action: Option<(&Value, Display)>,
    raw: impl FnOnce() -> String,
) -> El {
    let open = trigger_inner::sub_key_open_indexed(s.expanded(), c.id, "cua", n);
    let state = action.and_then(|(a, _)| a["state"].as_str());
    let running = state == Some("running") && action.is_some_and(|(_, d)| d.busy());
    let interrupted = state == Some("running") && !running;
    let detail = action
        .and_then(|(a, _)| a["image"].as_str().or_else(|| a["detail"].as_str()))
        .filter(|v| !v.is_empty());
    let shimmer = running.then(|| crate::working::shimmer(s, p, name, UI.lh(20.0)));
    let line = trigger_inner::execute_call_line(
        p,
        n,
        name,
        detail,
        shimmer,
        [true, open, state == Some("error"), interrupted],
    );
    let glyph = match state {
        Some("completed") => &icons::CIRCLE_CHECK,
        Some("running") if interrupted => &icons::MINUS,
        None => &icons::CODE_SLASH,
        _ => &icons::MONITOR,
    };
    let line = row()
        .w_full()
        .gap(6.0)
        .center_y()
        .child(icon(glyph, 14.0).color(p.icon_muted))
        .child(
            line.shrink()
                .min_w(0.0)
                .on_press(crate::disclosure::toggle::<S>(
                    sub_key(c.id, format_args!("cua-{n}")),
                    format!("tool-{}", c.id),
                )),
        );
    let details = open.then(|| {
        crate::disclosure::reveal(
            s.knobs(),
            console::capped(super::log::visible::<S>(
                p,
                &raw(),
                super::TOOL_CODE,
                p.muted,
                false,
                20.0,
            )),
        )
    });
    trigger_inner::execute_call_item(n, line, details)
}
