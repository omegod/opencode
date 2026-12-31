use opencode_feature_history::message_nav::{Cursor, MessageNavHost, Seek, jump, prompt_ids, reading_prompt};
use crate::message_nav::jump_to;
use crate::{App, Source};
use opencode_kernel::{AppEnv, Slot};
use opencode_kit::{model::{Message, Part, Transcript}, servers::ServerKey};
use opencode_ui::{focus::FocusExt, palette::{Elevate, Pal}};
use rune::{El, Key, TextStyle, Tx, col, el, row, text};
use std::{sync::Arc, time::Duration};

pub(super) static SLOT: Slot<Outline> = Slot::new();

#[derive(Default)]
pub(super) struct Outline {
    session: String,
    server: Option<ServerKey>,
    index: Index,
    navigation: Navigation,
    interaction: Interaction,
    preview: Option<Preview>,
    reading: Option<String>,
    offset: std::cell::Cell<Option<f32>>,
}

#[derive(Default)]
enum Interaction {
    #[default]
    Idle,
    Waiting(Arc<str>, f64),
    Pointer(Arc<str>),
    Keyboard(Arc<str>),
    Closing(Arc<str>, f64),
}

enum Event<'a> { Enter(&'a str), Leave(&'a str), Focus(&'a str), Blur(&'a str), Click, Tick }

impl Interaction {
    fn card(&self) -> Option<&Arc<str>> {
        match self {
            Self::Pointer(id) | Self::Keyboard(id) | Self::Closing(id, _) => Some(id),
            _ => None,
        }
    }

    fn step(&mut self, event: Event<'_>, now: f64) {
        use Interaction::*;
        *self = match (&*self, event) {
            (_, Event::Click) => Idle,
            (_, Event::Focus(id)) => Keyboard(id.into()),
            (Keyboard(i), Event::Blur(id)) if &**i == id => Idle,
            (Closing(i, _), Event::Enter(id)) if &**i == id => Pointer(i.clone()),
            (_, Event::Enter(id)) => Waiting(id.into(), now + 0.12),
            (Waiting(i, _), Event::Leave(id)) if &**i == id => Idle,
            (Pointer(i), Event::Leave(id)) if &**i == id => Closing(i.clone(), now + 0.08),
            (Waiting(id, due), Event::Tick) if now >= *due => Pointer(id.clone()),
            (Closing(_, due), Event::Tick) if now >= *due => Idle,
            _ => return,
        };
    }
}

fn interact(s: &mut App, event: Event<'_>, tx: &mut Tx) {
    let now = s.clock();
    let data = s.kernel.slots.get_mut(&SLOT);
    let before = data.interaction.card().cloned();
    data.interaction.step(event, now);
    if let Interaction::Waiting(_, due) | Interaction::Closing(_, due) = data.interaction {
        tx.wake_after(Duration::from_secs_f64((due - now).max(0.0)));
    }
    if data.interaction.card() == before.as_ref() { return; }
    data.preview = None;
    let Some(id) = data.interaction.card().cloned() else { return };
    let Some(t) = s.transcripts.get(&data.session) else { return };
    let Some(index) = t.cold.chunk_index_of(&id) else { return };
    let chunk = t.cold_chunks()[index].clone();
    let deliver = s.deliverer();
    let _ = rune::task::spawn("outline-preview", move || {
        let Some(preview) = chunk.read_messages().and_then(|messages| preview(&messages, &id)) else { return };
        deliver(Box::new(move |s: &mut App, _: &mut Tx| {
            if s.kernel.slots.untracked(&SLOT).interaction.card().is_some_and(|active| Arc::ptr_eq(active, &id)) {
                s.kernel.slots.get_mut(&SLOT).preview = Some(preview);
            }
        }));
    });
}

#[derive(Default)]
enum Index {
    #[default]
    Idle,
    Covered(u64),
    Loading,
    RetryAt(f64),
    Ready(Vec<jump::Prompt>),
}

impl Index {
    fn history(&self) -> &[jump::Prompt] {
        match self { Self::Ready(history) => history, _ => &[] }
    }
}

#[derive(Default)]
enum Navigation {
    #[default]
    Idle,
    Seeking { target: String, due: f64 },
}

pub(crate) fn cancel(s: &mut App) {
    if matches!(s.kernel.slots.untracked(&SLOT).navigation, Navigation::Seeking { .. }) {
        s.kernel.slots.get_mut(&SLOT).navigation = Navigation::Idle;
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
    let server = crate::servers::runtime::active(s);
    if current.session != sid || current.server.as_ref() != Some(server) {
        *s.kernel.slots.get_mut(&SLOT) = Outline { session: sid.to_owned(), server: Some(server.clone()), ..Default::default() };
        tx.wake_after(Duration::from_millis(16));
        return true;
    }
    if let Interaction::Waiting(_, due) | Interaction::Closing(_, due) = current.interaction {
        if s.clock() >= due {
            interact(s, Event::Tick, tx);
            return true;
        }
        tx.wake_after(Duration::from_secs_f64((due - s.clock()).max(0.0)));
    }
    let end = s.timeline_at_end(sid);
    let offset = (!end).then(|| s.timeline_scroll_offset(sid));
    if let Some([x, y, w, _]) = s.message_nav().view.get()
        && current.offset.replace(offset) != offset {
        if end {
            tx.keep_on_screen("outline-last");
            s.kernel.slots.get_mut(&SLOT).reading = None;
            return true;
        }
        let session = sid.to_owned();
        tx.element_at_in(format!("scroll-{sid}"), x + w * 0.5, y + 100.0, move |s: &mut App, picked, tx| {
            let data = s.kernel.slots.untracked(&SLOT);
            if data.session != session || data.offset.get() != offset { return; }
            if let Some(id) = picked.and_then(|node| reading_prompt(s, &session, node.path()))
                && data.reading.as_ref() != Some(&id) {
                if matches!(data.interaction, Interaction::Idle) { tx.keep_on_screen(format!("outline-{id}")); }
                s.kernel.slots.get_mut(&SLOT).reading = Some(id);
            }
        });
    }
    if let Navigation::Seeking { target, due } = &current.navigation {
        let (sid, target, due) = (sid.to_owned(), target.clone(), *due);
        if jump_to(s, &sid, &target, tx) { cancel(s); return true; }
        if s.clock() >= due || s.all_pages_loaded(&sid) {
            cancel(s);
            crate::status_toast::fail(s, opencode_i18n::t!("rune.outline.failed"), "");
            return true;
        }
        s.read_toward_place(&sid, tx);
        tx.wake_after(Duration::from_millis(100));
        return false;
    }
    if !s.pages.first_read_done(sid) || !s.pages.more_above(sid) { return false; }
    let Some(t) = s.transcript(sid) else { return false };
    match current.index {
        Index::Ready(_) | Index::Loading => return false,
        Index::Covered(rev) if rev == t.structural_rev() => return false,
        Index::RetryAt(due) if s.clock() < due => {
            tx.wake_after(Duration::from_secs_f64(due - s.clock()));
            return false;
        }
        _ => {}
    }
    if local_ids(s, sid, t).len() >= 20 {
        s.kernel.slots.get_mut(&SLOT).index = Index::Covered(t.structural_rev());
        return false;
    }
    let Source::Live { server, .. } = &*s.source else { return false };
    let sid = sid.to_owned();
    let server = server.clone();
    let peer = s.active_server();
    let deliver = s.deliverer();
    let attachment = opencode_i18n::t!("common.attachment");
    let spawned = opencode_kit::async_task::spawn_async("outline-index", async move {
        let history = jump::read_prompts(&server, &sid, &attachment, true).await;
        deliver(Box::new(move |s: &mut App, tx: &mut Tx| {
            let current = s.kernel.slots.untracked(&SLOT);
            if current.session != sid || current.server.as_ref() != Some(&peer) || !matches!(current.index, Index::Loading) { return; }
            if !matches!(&*s.source, Source::Live { server: active, .. } if active.base == server.base) {
                s.kernel.slots.get_mut(&SLOT).index = Index::Idle;
                return;
            }
            let Ok(mut history) = history else { retry(s, tx); return };
            history.sort_by_key(|p| p.created);
            for item in &mut history {
                item.text.truncate(item.text.floor_char_boundary(512));
                item.text.shrink_to_fit();
            }
            s.kernel.slots.get_mut(&SLOT).index = Index::Ready(history);
            tx.instant();
        }));
    });
    if spawned.is_ok() {
        s.kernel.slots.get_mut(&SLOT).index = Index::Loading;
    } else {
        retry(s, tx);
    }
    true
}

fn retry(s: &mut App, tx: &mut Tx) {
    s.kernel.slots.get_mut(&SLOT).index = Index::RetryAt(s.clock() + 3.0);
    tx.wake_after(Duration::from_secs(3));
}

fn local_ids(s: &App, sid: &str, t: &Transcript) -> Vec<String> {
    // The row projection only covers the hot suffix and excludes undelivered steers.
    // Packed turns precede it and retain their user IDs without unpacking the body.
    let hot = prompt_ids(s, sid);
    if !t.has_cold() { return hot; }
    t.visible_user_message_ids(s.session_revert(sid)).into_iter()
        .filter(|id| !t.contains_hot_id(id)).map(str::to_owned).chain(hot).collect()
}

struct Preview {
    question: String,
    answer: Option<String>,
}

pub(crate) fn estimated_bytes(s: &App) -> usize {
    let Some(data) = s.kernel.slots.try_untracked(&SLOT) else { return 0 };
    let history = match &data.index {
        Index::Ready(items) => items.capacity() * size_of::<jump::Prompt>()
            + items.iter().map(|p| p.id.capacity() + p.text.capacity()).sum::<usize>(),
        _ => 0,
    };
    let preview = data.preview.as_ref().map_or(0, |p| p.question.capacity() + p.answer.as_ref().map_or(0, String::capacity));
    data.session.capacity() + data.reading.as_ref().map_or(0, String::capacity) + history + preview
}

fn preview(messages: &[Message], id: &str) -> Option<Preview> {
    let mut messages = messages.iter();
    let question = messages.find_map(|m| match m {
        Message::User { id: mid, text } if mid == id => Some(text.as_cow().chars().take(180).collect()),
        _ => None,
    })?;
    let answer = messages.take_while(|m| !matches!(m, Message::User { .. })).find_map(|m| {
        let Message::Assistant(a) = m else { return None };
        a.parts.iter().find_map(|part| match part {
            Part::Text { text } if !text.is_blank() => Some(text.as_cow().chars().take(240).collect()),
            _ => None,
        })
    });
    Some(Preview { question, answer })
}

pub(crate) fn view(s: &App, p: &Pal, sid: &str, page_key: &'static str) -> Option<El> {
    if !s.settings.conversation_outline.unwrap_or(false) { return None; }
    let nav = s.message_nav();
    let [_, top, w, height] = rune::memo::window_layout(page_key).or_else(|| nav.page.get())?;
    // Leave the full rail hit area outside the centered composer.
    let inset = 12.0;
    let rail_width = 36.0;
    if w < 864.0 || w < session_view::style::dock_w() + 2.0 * (inset + rail_width) { return None; }
    let data = s.kernel.slots.get(&SLOT);
    if data.session != sid { return None; }
    let transcript = s.transcript(sid)?;
    let history = data.index.history();
    let items: Vec<_> = history.iter().filter(|item| !transcript.contains_id(&item.id)
        && s.session_revert(sid).is_none_or(|r| item.id.as_str() < r)).map(|item| item.id.clone())
        .chain(local_ids(s, sid, transcript)).collect();
    if items.len() < 2 { return None; }
    let count = items.len();
    let focus = match &data.interaction {
        Interaction::Waiting(id, _) | Interaction::Pointer(id) | Interaction::Keyboard(id) => items.iter().position(|item| item == id.as_ref()),
        _ => None,
    };
    let card = data.interaction.card().map(AsRef::as_ref);
    let mut preview_card = None;
    let mut body = col().key("outline-items").w_full().py(4.0);
    let wave = rune::Anim::new(rune::Curve::tween(0.15, rune::Easing::EASE_OUT));
    let end = s.timeline_at_end(sid);
    let running = s.family_busy(sid);
    let reading = match &nav.cursor {
        Cursor::Selected { prompt, seek, .. } if !matches!(seek, Seek::Stale) => Some(prompt),
        _ if end => items.last(),
        _ => data.reading.as_ref(),
    };
    let tab_stop = match data.interaction {
        Interaction::Keyboard(_) => focus,
        _ => None,
    }.or_else(|| items.iter().position(|id| Some(id) == reading)).unwrap_or(0);
    for (i, id) in items.iter().enumerate() {
        let last = i + 1 == count;
        let seeking = matches!(&data.navigation, Navigation::Seeking { target, .. } if target == id);
        let active = reading == Some(id);
        let (length, opacity, ink) = match focus.map(|n| n.abs_diff(i)) {
            _ if seeking => (31.2, 1.0, p.text),
            Some(0) => (31.2, 1.0, p.text),
            Some(1) => (20.4, 0.86, p.muted),
            Some(2) => (15.0, 0.72, p.muted),
            None if active => (12.0, 0.9, p.text),
            _ if last && running => (12.0, 0.72, p.muted),
            _ => (12.0, 0.58, p.muted),
        };
        let key = format!("outline-{id}");
        if card == Some(id.as_str()) && let Some(y) = rune::memo::window_layout_with(&key, |r| r[1]) {
            let hot = transcript.hot_index_of(id).and_then(|i| preview(&transcript.messages[i..], id));
            let content = hot.as_ref().or(data.preview.as_ref());
            let question = content.map(|p| p.question.clone()).or_else(|| history.iter().find(|p| &p.id == id).map(|p| p.text.clone()));
            let answer = content.map(|p| p.answer.clone().unwrap_or_else(|| {
                if running && last { opencode_i18n::t!("rune.outline.running").into() } else { opencode_i18n::t!("rune.outline.empty").into() }
            }));
            let y = (y - top).clamp(4.0, (height - 122.0).max(4.0));
            preview_card = question.map(|question| col().key("outline-preview").absolute(44.0, y).w(310.0).padding(8.0).gap(8.0)
                .radius(8.0).fill(p.bg_base).elevate(p.floating).inert()
                .child(text(question).font(TextStyle::new(13.0, 530.0).lh(18.0)).color(p.text).wrap_anywhere().max_lines(2))
                .children(answer.map(|answer| text(answer).font(TextStyle::new(13.0, 400.0).lh(18.0)).color(p.muted).wrap_anywhere().max_lines(3))));
        }
        let session = sid.to_owned();
        let id: Arc<str> = id.as_str().into();
        let hovered = id.clone();
        let focused = id.clone();
        let button = row().key(format!("outline-stop-{i}")).w_full().h(10.0).center_y().role("button")
            .label(format!("{} {}", opencode_i18n::t!("rune.outline.title"), i + 1)).tab_index(if i == tab_stop { 0 } else { -1 }).focus_inset(p)
            .on_hover_change(move |s: &mut App, inside: bool, tx| interact(s, if inside { Event::Enter(&hovered) } else { Event::Leave(&hovered) }, tx))
            .on_focus_change(move |s: &mut App, inside: bool, tx: &mut Tx| {
                // Mouse-down also focuses the row. Only keyboard focus owns a persistent preview.
                if inside && !tx.focus_visible() { return; }
                interact(s, if inside { Event::Focus(&focused) } else { Event::Blur(&focused) }, tx);
            })
            .on_key(move |_: &mut App, ev: &rune::KeyEvent, tx: &mut Tx| {
                let index = match ev.key {
                    Key::Up => i.saturating_sub(1), Key::Down => (i+1).min(count-1),
                    Key::Home => 0, Key::End => count-1, _ => return false,
                };
                tx.keep_on_screen(format!("outline-stop-{index}"));
                tx.focus(format!("outline-stop-{index}"), true);
                true
            })
            .on_press(move |s: &mut App, tx: &mut Tx| {
                if !tx.by_keys() { interact(s, Event::Click, tx); }
                cancel(s);
                if !jump_to(s, &session, &id, tx) {
                    let due = s.clock() + 30.0;
                    s.kernel.slots.get_mut(&SLOT).navigation = Navigation::Seeking { target: id.to_string(), due };
                    tx.wake_after(Duration::from_millis(1));
                }
            }).child(el().key(if last { "outline-last" } else { "line" }).size(length, 2.0).radius(1.0).fill(ink).opacity(opacity).animate_layout().frame_motion(wave).opacity_motion(wave))
            .children(seeking.then(|| el().size(5.0, 5.0).radius(2.5).fill(p.accent)));
        body = body.child(row().key(key).w_full().h(10.0).child(button));
    }
    let viewport = col().w_full().h(count as f32 * 10.0 + 8.0).shrink().min_h(0.0)
        .scroll_fade(rune::ScrollFade::feather(24.0).blur(2.0))
        .scroll_margin(24.0);
    let scroll = opencode_ui::scroller::scroller("outline-scroll");
    let rail = if end { scroll.stick_bottom() } else { scroll }.hidden(viewport, body);
    Some(col().key("outline").pin(Some(inset), Some(0.0), None, Some(0.0)).w(rail_width)
        .justify_center().paint_order(2)
        .child(col().w_full().h_frac(0.6).min_h(0.0).justify_center().child(rail))
        .children(preview_card))
}
