use super::{Cursor, MessageNavHost, jump, jump_to, prompt_ids};
use crate::{App, Source};
use opencode_kernel::{AppEnv, Slot};
use opencode_kit::model::{Message, Part};
use opencode_ui::{focus::FocusExt, palette::Pal};
use rune::{El, Tx, col, el, row};
use std::time::Duration;

pub(super) static SLOT: Slot<Outline> = Slot::new();

#[derive(Default)]
pub(super) struct Outline {
    session: String,
    history: Vec<jump::Prompt>,
    state: State,
    hover: Option<usize>,
}

#[derive(Default)]
enum State {
    #[default]
    Idle,
    Loading,
    Ready,
    Seeking { target: String, due: f64 },
}

pub(crate) fn cancel(s: &mut App) {
    if matches!(s.kernel.slots.untracked(&SLOT).state, State::Seeking { .. }) {
        s.kernel.slots.get_mut(&SLOT).state = State::Ready;
    }
}

pub(super) fn poll(s: &mut App, tx: &mut Tx) -> bool {
    let current = s.kernel.slots.untracked(&SLOT);
    let sid = s.displayed_session_id().filter(|_| s.settings.conversation_outline.unwrap_or(false));
    let Some(sid) = sid else {
        if current.session.is_empty() { return false; }
        *s.kernel.slots.get_mut(&SLOT) = Outline::default();
        return true;
    };
    if current.session != sid {
        *s.kernel.slots.get_mut(&SLOT) = Outline { session: sid.to_owned(), ..Default::default() };
        tx.wake_after(Duration::from_millis(16));
        return true;
    }
    match &current.state {
        State::Idle if s.pages.first_read_done(sid) => {
            let sid = sid.to_owned();
            s.kernel.slots.get_mut(&SLOT).state = State::Ready;
            if s.all_pages_loaded(&sid) || prompt_ids(s, &sid).len() >= 20 { return true; }
            let Source::Live { server, .. } = &*s.source else { return true };
            let server = server.clone();
            let deliver = s.deliverer();
            let attachment = opencode_i18n::t!("common.attachment");
            if opencode_kit::async_task::spawn_async("outline-index", async move {
                let history = jump::read_prompts(&server, &sid, &attachment, true).await;
                deliver(Box::new(move |s: &mut App, tx: &mut Tx| {
                    if !matches!(&*s.source, Source::Live {server: active, ..} if active.base == server.base) { return; }
                    let data = s.kernel.slots.get_mut(&SLOT);
                    if data.session != sid || !matches!(data.state, State::Loading) { return; }
                    data.state = State::Ready;
                    data.history = history.unwrap_or_default();
                    data.history.sort_by_key(|p| p.created);
                    for item in &mut data.history { item.text.truncate(item.text.floor_char_boundary(512)); }
                    tx.instant();
                }));
            }).is_ok() { s.kernel.slots.get_mut(&SLOT).state = State::Loading; }
            true
        }
        State::Seeking { target, due } => {
            let (sid, target, due) = (sid.to_owned(), target.clone(), *due);
            if jump_to(s, &sid, &target, tx) { cancel(s); return true; }
            if s.clock() >= due || s.all_pages_loaded(&sid) {
                cancel(s);
                crate::status_toast::fail(s, opencode_i18n::t!("rune.outline.failed"), "");
                return true;
            }
            s.read_toward_place(&sid, tx);
            tx.wake_after(Duration::from_millis(100));
            false
        }
        _ => false,
    }
}

pub(crate) fn view(s: &App, p: &Pal, sid: &str, width: f32) -> Option<El> {
    if !s.settings.conversation_outline.unwrap_or(false) { return None; }
    let nav = s.message_nav();
    let [_, _, w, _] = nav.page.get()?;
    if w < 864.0 || w < width + 112.0 { return None; }
    let data = s.kernel.slots.get(&SLOT);
    if data.session != sid { return None; }
    let transcript = s.transcript(sid)?;
    let visible = prompt_ids(s, sid);
    let mut items: Vec<_> = data.history.iter().filter(|item| !transcript.contains_id(&item.id)
        && s.session_revert(sid).is_none_or(|r| item.id.as_str() < r)).map(|item| (item.id.clone(), item.text.clone())).collect();
    let mut ids = visible.iter().peekable();
    for m in &transcript.messages {
        match m {
            Message::User { id, text } if ids.peek() == Some(&id) => {
                ids.next();
                items.push((id.clone(), text.as_cow().chars().take(120).collect()));
            }
            Message::Assistant(a) if let Some((_, preview)) = items.last_mut() && !preview.contains("\n\n") => {
                if let Some(body) = a.parts.iter().find_map(|part| match part { Part::Text { text } if !text.is_blank() => Some(text.as_cow()), _ => None }) {
                    preview.push_str("\n\n");
                    preview.extend(body.chars().take(180));
                }
            }
            _ => {}
        }
    }
    if items.len() < 2 { return None; }
    let mut body = col().key("outline-items").w_full();
    for (i, (id, preview)) in items.into_iter().enumerate() {
        let active = matches!(&data.state, State::Seeking { target, .. } if *target == id)
            || matches!(&nav.cursor, Cursor::Selected { prompt, .. } if *prompt == id);
        let length = match data.hover.map(|n| n.abs_diff(i)) { Some(0) => 26.0, Some(1) => 17.0, Some(2) => 12.5, _ => 10.0 };
        let session = sid.to_owned();
        body = body.child(row().key(format!("outline-{id}")).w_full().h(10.0).center().role("button").label(preview.clone()).help(preview).focus_inset(p)
            .on_hover_change(move |s: &mut App, inside: bool, _| s.kernel.slots.get_mut(&SLOT).hover = inside.then_some(i))
            .on_press(move |s: &mut App, tx: &mut Tx| {
                cancel(s);
                if !jump_to(s, &session, &id, tx) {
                    let due = s.clock() + 30.0;
                    s.kernel.slots.get_mut(&SLOT).state = State::Seeking { target: id.clone(), due };
                    tx.wake_after(Duration::from_millis(1));
                }
            }).child(el().size(length, 2.0).radius(1.0).fill(if active { p.accent } else { p.icon_muted })));
    }
    let viewport = col().key("outline").pin(Some(8.0), Some(64.0), None, Some(16.0)).w(36.0).paint_order(2);
    Some(opencode_ui::scroller::scroller("outline-scroll").hidden(viewport, body))
}
