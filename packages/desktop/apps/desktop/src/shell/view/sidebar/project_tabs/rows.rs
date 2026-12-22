use super::*;
use crate::popup::MenuButton as _;
use crate::tabs::pins::{self, PinRef};
use opencode_kit::model::{Message, SessionInfo, Transcript, message_created};
use opencode_ui::style::{Dot, status_dot};
use rune::AnimExt;

fn title_hovered(s: &App, uid: &str) -> bool {
    let state = s.kernel.slots.get(&STATE);
    state.hovered.as_deref() == Some(uid)
        && !matches!(state.drag, Gesture::Sorting(..))
        && !*s.appearance_state.reduced_motion
}

fn session_title(s: &App, p: &Pal, uid: &str, title: String, end_min: f32) -> El {
    let key = format!("project-title-{uid}");
    let hovered = title_hovered(s, uid);
    let viewport = row()
        .key(key.clone())
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .h(20.0)
        .center_y()
        .clip_soft(0.0);
    if hovered
        && let Some(width) = rune::memo::layout_with(&key, |r| r[2])
    {
        // Hover drops the relative time from the end slot's layout, so the title gains that
        // width; the rest layout only knows the old box, and the slide must use the real one.
        let end = format!("project-end-{uid}");
        let width = width + rune::memo::layout_with(&end, move |r| (r[2] - end_min).max(0.0)).unwrap_or(0.0);
        let full = rune::text::measure(&title, &[], ROW, None).0.ceil();
        let overflow = full - width;
        if width > 0.0 && overflow > 1.0 {
            let dx = if opencode_i18n::direction() == opencode_i18n::Direction::Rtl {
                overflow
            } else {
                -overflow
            };
            let slide = rune::Anim::new(rune::Curve::tween((overflow / 42.0).max(0.35), rune::Easing::LINEAR)).delay(0.45);
            return viewport.child(
                text(title)
                    .key("label")
                    .font(ROW)
                    .color(p.text)
                    .w(full)
                    .shrink_by(0.0)
                    .offset(dx, 0.0)
                    .offset_motion(slide),
            );
        }
    }
    viewport.child(section_head::fade(
        text(title)
            .key("label")
            .font(ROW)
            .color(p.text)
            .shrink()
            .min_w(0.0)
            .offset(0.0, 0.0)
            .offset_motion(rune::Anim::INSTANT),
        ROW,
    ))
}

fn button(p: &Pal, key: &str, label: &'static str, glyph: &'static Icon) -> El {
    row()
        .key(key)
        .role("button")
        .label_static(label)
        .help(label)
        .size(20.0, 20.0)
        .radius(4.0)
        .focus_inset(p)
        .center()
        .hover(p.hover)
        .press(p.pressed)
        .child(icon(glyph, 15.0).color(p.icon_muted))
}

pub(super) fn project(p: &Pal, g: &Group, open: bool) -> El {
    let id = g.id.clone();
    let context = id.clone();
    let menu = id.clone();
    let new_id = id.clone();
    let anchor = format!("project-menu-{id}");
    let server = g.server.clone();
    let dir = g.directory.clone();
    let controls = row()
        .gap(4.0)
        .center_y()
        .child(
            button(p, &anchor, t!("common.moreOptions"), &ic::OUTLINE_DOTS)
                .menu_button(anchor.clone(), move |s: &mut App, tx: &mut Tx| {
                    menu::group_header(s, &menu, rune::PopupAnchor::Key(anchor.clone()), tx)
                }),
        )
        .child(
            button(p, "new", t!("rune.projectTabs.new"), &ic::EDIT).on_press(move |s: &mut App, tx: &mut Tx| {
                if folded(s, &new_id) {
                    toggle(s, &new_id, tx);
                }
                s.open_draft_in(&server, &dir, tx);
            }),
        );
    let node = row()
        .key(id.clone())
        .role("button")
        .label(g.name.clone())
        .expanded(open)
        .h(drag::HEIGHT)
        .w_full()
        .pl(6.0)
        .pr(4.0)
        .gap(6.0)
        .center_y()
        .radius(6.0)
        .hover_group_focus()
        .focus_inset(p)
        .hover(p.hover)
        .press(p.pressed)
        .child(icon(if open { &rune_kit::glyphs::FOLDER_OPEN } else { &ic::FOLDER }, 16.0).color(p.icon_muted))
        .child(text(g.name.clone()).font(ROW).color(p.faint).grow(1.0).shrink().min_w(0.0))
        .child(session_view::style::hover_reveal(controls))
        .on_secondary_press(move |s: &mut App, press: rune::PointerPress, tx: &mut Tx| {
            menu::group_header(s, &context, press.into(), tx)
        });
    draggable(id, node, drag::Kind::Project, toggle)
}

pub(super) fn session(s: &App, p: &Pal, uid: String, pin: Option<PinRef>) -> El {
    let tab = s.tab(&uid);
    let title = tab
        .map(|t| crate::view::tab_strip::face(s, t).title.to_string())
        .unwrap_or_else(|| {
            let Some(r) = &pin else { return String::new() };
            let info = (r.server == *crate::servers::runtime::active(s))
                .then(|| s.session_untracked(&r.session_id))
                .flatten();
            let closed = s.gestures.closed.entries().find(|e| e.tab.is(&r.server, &r.session_id));
            crate::tabs::tab_title(
                info.map(|i| &*i.title)
                    .or_else(|| closed.map(|e| e.tab.title.as_str()))
                    .unwrap_or(""),
            )
        });
    let active = !s.settings_open() && s.current_tab_str() == Some(uid.as_str());
    let end_min = if pin.is_some() { 42.0 } else { 20.0 };
    let hovered = title_hovered(s, &uid);
    let mut controls = row().gap(2.0).center_y();
    if let Some(r) = pin.clone() {
        controls = controls.child(
            button(
                p,
                "unpin",
                t!("sidebar.recent.unpin"),
                &crate::shell::navigation::row_actions::PIN,
            )
            .on_press(move |s: &mut App, tx: &mut Tx| {
                pins::update(s, |doc| doc.unpin(&r));
                if s.tab(&r.uid()).is_none()
                    && crate::servers::runtime::with_server(s, &r.server, |s| s.open_in_background(&r.session_id)).is_none()
                {
                    pins::open_pin(s, &r, tx);
                }
            }),
        );
    }
    let close = uid.clone();
    let pinned = pin.clone();
    controls = controls.child(button(p, "close", t!("common.closeTab"), &ic::XMARK_SMALL).on_press(
        move |s: &mut App, tx: &mut Tx| match &pinned {
            Some(r) => pins::close(s, r, tx),
            None => s.close_tab(&close, tx),
        },
    ));
    let status = match &pin {
        Some(r) => pins::status_of_tab(s, r, tab, None),
        None => tab.and_then(|t| s.tab_status_of(t)),
    };
    let rest = match status {
        Some(crate::TabStatus::Unread) => Some(status_dot(p, Dot::Unread, 6.0)),
        Some(crate::TabStatus::Attention) => Some(status_dot(p, Dot::Attention, 6.0)),
        Some(crate::TabStatus::Failed) => Some(status_dot(p, Dot::Failed, 6.0)),
        Some(crate::TabStatus::Busy) | None => tab
            .filter(|t| !t.is_draft())
            .map(|t| session_time(s, t))
            .filter(|ms| *ms > 0)
            .map(|ms| {
                text(opencode_feature_switcher::relative_time(s.now_minute_ms(), ms))
                    .font(TextStyle::new(11.0, 440.0).lh(14.0))
                    .color(p.faint)
            }),
    };
    let context = uid.clone();
    let hover = uid.clone();
    let item = row()
        .key(format!("project-tab-{uid}"))
        .role("button")
        .label(title.clone())
        .w_full()
        .h(drag::HEIGHT)
        .pl(6.0)
        .pr(4.0)
        .gap(4.0)
        .center_y()
        .radius(6.0)
        .hover_group_focus()
        .focus_inset(p)
        .hover(p.hover)
        .press(p.pressed)
        .fill(if active { p.pressed } else { Color::TRANSPARENT })
        .child(
            row().key("activity").size(18.0, 20.0).center().children(
                matches!(status, Some(crate::TabStatus::Busy))
                    .then(|| session_view::style::tab_busy_glyph(&crate::palette::kit(p), 14.0)),
            ),
        )
        .child(session_title(s, p, &uid, title, end_min))
        .on_hover_change(move |s: &mut App, inside, tx: &mut Tx| {
            let hovered = &mut s.kernel.slots.get_mut(&STATE).hovered;
            if inside {
                *hovered = Some(hover.clone());
            } else if hovered.as_ref() == Some(&hover) {
                *hovered = None;
            }
            tx.animated();
        })
        .child(
            row()
                .key(format!("project-end-{uid}"))
                .center()
                .min_w(end_min)
                .h(20.0)
                .children(rest.filter(|_| !hovered))
                .child(session_view::style::hover_reveal(controls.pin(
                    None,
                    Some(0.0),
                    Some(0.0),
                    None,
                ))),
        )
        .on_secondary_press(move |s: &mut App, press: rune::PointerPress, tx: &mut Tx| {
            if let Some(target) = s.tab(&context).map(|t| crate::view::tab_strip::target(s, t)) {
                crate::session_menu::open(s, target, press, tx);
            }
        });
    if let Some(r) = pin {
        return item.on_press(move |s: &mut App, tx: &mut Tx| pins::open_pin(s, &r, tx));
    }
    draggable(uid, item, drag::Kind::Session, App::select_tab)
}

fn session_time(s: &App, t: &crate::tabs::Tab) -> i64 {
    // Permission and metadata changes also bump time.updated, even on dormant tabs.
    let activity = |info: Option<&SessionInfo>, transcript: Option<&Transcript>| {
        let last = match transcript.and_then(|tr| tr.messages.last()) {
            Some(Message::Assistant(a)) => a.completed.unwrap_or(a.created),
            Some(message) => message_created(message).unwrap_or(0),
            None => 0,
        };
        last.max(info.map_or(0, |i| i.idle.unwrap_or(0)))
    };
    if t.server == *s.checkout.active_untracked() {
        return activity(s.session_untracked(&t.id), rune::Tracked::untracked(&s.transcripts).get(&t.id));
    }
    s.checkout
        .with_parked_nav(&t.server, |link, _, _, _, _| {
            link.with_home_data(|_, sessions, transcripts, _, _| {
                activity(sessions.iter().find(|i| i.id.as_str() == t.id), transcripts.get(&t.id))
            })
        })
        .flatten()
        .unwrap_or(0)
}
