use super::{Cursor, MessageNavHost, jump, jump_to, prompt_ids};
use crate::{App, Source};
use opencode_kernel::{AppEnv, Slot};
use opencode_kit::model::{Message, Part};
use opencode_ui::{focus::FocusExt, palette::{Elevate, Pal}};
use rune::{El, Key, TextStyle, Tx, col, el, row, text};
use std::time::Duration;

pub(super) static SLOT: Slot<Outline> = Slot::new();

#[derive(Default)]
pub(super) struct Outline {
    session: String,
    history: Vec<jump::Prompt>,
    state: State,
    interaction: Interaction,
    reading: Option<String>,
    offset: std::cell::Cell<Option<f32>>,
    /// Earliest clock to retry the overview index after a failed or stale read.
    retry_at: f64,
}

#[derive(Default, Clone, Copy)]
enum Interaction {
    #[default]
    Idle,
    Waiting(usize, f64),
    Pointer(usize),
    Keyboard(usize),
    Closing(usize, f64),
}

enum Event { Enter(usize), Leave(usize), Focus(usize), Blur(usize), Tick }

impl Interaction {
    fn step(self, event: Event, now: f64) -> Self {
        use Interaction::*;
        match (self, event) {
            (_, Event::Focus(i)) => Keyboard(i),
            (Keyboard(i), Event::Blur(j)) if i == j => Idle,
            (Closing(i, _), Event::Enter(j)) if i == j => Pointer(i),
            (_, Event::Enter(i)) => Waiting(i, now + 0.12),
            (Waiting(i, _), Event::Leave(j)) if i == j => Idle,
            (Pointer(i), Event::Leave(j)) if i == j => Closing(i, now + 0.08),
            (Waiting(i, due), Event::Tick) if now >= due => Pointer(i),
            (Closing(_, due), Event::Tick) if now >= due => Idle,
            _ => self,
        }
    }
}

fn interact(s: &mut App, event: Event, tx: &mut Tx) {
    let now = s.clock();
    let data = s.kernel.slots.get_mut(&SLOT);
    data.interaction = data.interaction.step(event, now);
    if let Interaction::Waiting(_, due) | Interaction::Closing(_, due) = data.interaction {
        tx.wake_after(Duration::from_secs_f64((due - now).max(0.0)));
    }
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
            if let Some(id) = picked.and_then(|node| super::reading_prompt(s, &session, node.path()))
                && data.reading.as_ref() != Some(&id) {
                if matches!(data.interaction, Interaction::Idle) { tx.keep_on_screen(format!("outline-{id}")); }
                s.kernel.slots.get_mut(&SLOT).reading = Some(id);
            }
        });
    }
    match &current.state {
        State::Idle if s.pages.first_read_done(sid) => {
            if s.clock() < current.retry_at {
                return false;
            }
            if s.all_pages_loaded(sid) {
                s.kernel.slots.get_mut(&SLOT).state = State::Ready;
                return true;
            }
            // Index the recent prompts even when the timeline already shows many of them, so
            // page eviction or a reloaded transcript can never leave the rail without them.
            let Source::Live { server, .. } = &*s.source else { return false };
            let sid = sid.to_owned();
            let server = server.clone();
            let retry_at = s.clock() + 3.0;
            let deliver = s.deliverer();
            let attachment = opencode_i18n::t!("common.attachment");
            if opencode_kit::async_task::spawn_async("outline-index", async move {
                let history = jump::read_prompts(&server, &sid, &attachment, true).await;
                deliver(Box::new(move |s: &mut App, tx: &mut Tx| {
                    let same = matches!(&*s.source, Source::Live { server: active, .. } if active.base == server.base);
                    let now = s.clock();
                    let data = s.kernel.slots.get_mut(&SLOT);
                    if data.session != sid || !matches!(data.state, State::Loading) { return; }
                    let history = match history {
                        Ok(history) if same => history,
                        _ => {
                            // Keep what we have; index again once the source settles or the
                            // server answers, instead of staying on a loading state forever.
                            data.state = State::Idle;
                            data.retry_at = retry_at;
                            tx.wake_after(Duration::from_secs_f64((retry_at - now).max(0.0)));
                            return;
                        }
                    };
                    data.state = State::Ready;
                    data.history = history;
                    data.history.sort_by_key(|p| p.created);
                    for item in &mut data.history { item.text.truncate(item.text.floor_char_boundary(512)); }
                    tx.instant();
                }));
            }).is_ok() {
                s.kernel.slots.get_mut(&SLOT).state = State::Loading;
            } else {
                s.kernel.slots.get_mut(&SLOT).retry_at = retry_at;
            }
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
    let [_, top, w, height] = nav.page.get()?;
    if w < 864.0 || w < width + 64.0 { return None; }
    let data = s.kernel.slots.get(&SLOT);
    if data.session != sid { return None; }
    let transcript = s.transcript(sid)?;
    let items: Vec<_> = data.history.iter().filter(|item| !transcript.contains_id(&item.id)
        && s.session_revert(sid).is_none_or(|r| item.id.as_str() < r)).map(|item| item.id.clone())
        .chain(prompt_ids(s, sid)).collect();
    if items.len() < 2 { return None; }
    let count = items.len();
    let focus = match data.interaction {
        Interaction::Waiting(i, _) | Interaction::Pointer(i) | Interaction::Keyboard(i) => Some(i),
        _ => None,
    };
    let card = match data.interaction {
        Interaction::Pointer(i) | Interaction::Keyboard(i) | Interaction::Closing(i, _) => Some(i),
        _ => None,
    };
    let mut preview_card = None;
    let mut body = col().key("outline-items").w_full().py(4.0);
    let wave = rune::Anim::new(rune::Curve::tween(0.15, rune::Easing::EASE_OUT));
    let end = s.timeline_at_end(sid);
    let running = s.family_busy(sid);
    let reading = match &nav.cursor {
        Cursor::Selected { prompt, seek, .. } if !matches!(seek, super::Seek::Stale) => Some(prompt),
        _ if end => items.last(),
        _ => data.reading.as_ref(),
    };
    let tab_stop = match data.interaction {
        Interaction::Keyboard(i) => i,
        _ => items.iter().position(|id| Some(id) == reading).unwrap_or(0),
    };
    for (i, id) in items.iter().enumerate() {
        let last = i + 1 == count;
        let seeking = matches!(&data.state, State::Seeking { target, .. } if target == id);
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
        if card == Some(i) && let Some(y) = rune::memo::window_layout_with(&key, |r| r[1]) {
            let mut messages = transcript.messages.iter();
            let question = messages.find_map(|m| match m {
                Message::User { id: mid, text } if mid == id => Some(text.as_cow().chars().take(180).collect::<String>()),
                _ => None,
            });
            let answer = if question.is_some() {
                messages.take_while(|m| !matches!(m, Message::User { .. })).find_map(|m| {
                    let Message::Assistant(a) = m else { return None };
                    a.parts.iter().find_map(|part| match part {
                        Part::Text { text } if !text.is_blank() => Some(text.as_cow().chars().take(240).collect::<String>()),
                        _ => None,
                    })
                }).unwrap_or_else(|| if running && last { opencode_i18n::t!("rune.outline.running").into() } else { opencode_i18n::t!("rune.outline.empty").into() })
            } else { String::new() };
            let question = question.or_else(|| data.history.iter().find(|p| &p.id == id).map(|p| p.text.clone())).unwrap_or_default();
            let y = (y - top).clamp(4.0, (height - 122.0).max(4.0));
            preview_card = Some(col().key("outline-preview").absolute(44.0, y).w(310.0).padding(8.0).gap(8.0)
                .radius(8.0).fill(p.bg_base).elevate(p.floating).inert()
                .child(text(question).font(TextStyle::new(13.0, 530.0).lh(18.0)).color(p.text).wrap_anywhere().max_lines(2))
                .children((!answer.is_empty()).then(|| text(answer).font(TextStyle::new(13.0, 400.0).lh(18.0)).color(p.muted).wrap_anywhere().max_lines(3))));
        }
        let session = sid.to_owned();
        let id = id.clone();
        let button = row().key(format!("outline-stop-{i}")).w_full().h(10.0).center_y().role("button")
            .label(format!("{} {}", opencode_i18n::t!("rune.outline.title"), i + 1)).tab_index(if i == tab_stop { 0 } else { -1 }).focus_inset(p)
            .on_hover_change(move |s: &mut App, inside: bool, tx| interact(s, if inside { Event::Enter(i) } else { Event::Leave(i) }, tx))
            .on_focus_change(move |s: &mut App, inside: bool, tx| interact(s, if inside { Event::Focus(i) } else { Event::Blur(i) }, tx))
            .on_key(move |s: &mut App, ev: &rune::KeyEvent, tx: &mut Tx| {
                let index = match ev.key {
                    Key::Up => i.saturating_sub(1), Key::Down => (i+1).min(count-1),
                    Key::Home => 0, Key::End => count-1, _ => return false,
                };
                tx.keep_on_screen(format!("outline-stop-{index}"));
                tx.focus(format!("outline-stop-{index}"), true);
                interact(s, Event::Focus(index), tx);
                true
            })
            .on_press(move |s: &mut App, tx: &mut Tx| {
                cancel(s);
                if !jump_to(s, &session, &id, tx) {
                    let due = s.clock() + 30.0;
                    s.kernel.slots.get_mut(&SLOT).state = State::Seeking { target: id.clone(), due };
                    tx.wake_after(Duration::from_millis(1));
                }
            }).child(el().key(if last { "outline-last" } else { "line" }).size(length, 2.0).radius(1.0).fill(ink).opacity(opacity).animate_layout().frame_motion(wave).opacity_motion(wave))
            .children(seeking.then(|| el().size(5.0, 5.0).radius(2.5).fill(p.accent)));
        body = body.child(row().key(key).w_full().h(10.0).child(button));
    }
    let viewport = col().w_full().h(count as f32 * 10.0 + 8.0).shrink().min_h(0.0);
    let scroll = opencode_ui::scroller::scroller("outline-scroll");
    let rail = if end { scroll.stick_bottom() } else { scroll }.hidden(viewport, body);
    Some(col().key("outline").pin(Some(12.0), Some(0.0), None, Some(0.0)).w(36.0).py(48.0)
        .justify_center().paint_order(2).child(rail).children(preview_card))
}
