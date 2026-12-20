//! Electron's session-working indicator: tokens follow the trailing edge, only new lines roll.
use super::{LiveActivity, Pal, TimelineHost, UI};
use crate::detail::{Category, Detail, Placement};
use rune::{El, Live, row, text};

struct Line {
    offset: usize,
    text: String,
}

#[derive(Default)]
pub(super) enum Summary {
    #[default]
    Idle,
    Showing(Box<Track>),
}

pub(super) struct Track {
    source: String,
    current: Line,
    motion: Motion,
    position: u32,
    reel: Live<[f32; 2]>,
}

enum Motion {
    Still,
    Rolling { leaving: Line, until: f64, pending: Vec<Line> },
}

impl Summary {
    pub(super) fn due(&self) -> Option<f64> {
        if let Self::Showing(track) = self
            && let Motion::Rolling { until, .. } = track.motion
        {
            return Some(until);
        }
        None
    }
}

impl Track {
    fn update(&mut self, line: Line, now: f64) {
        let mut next = None;
        let mut rest = Vec::new();
        match &mut self.motion {
            Motion::Still if self.current.offset == line.offset => self.current = line,
            Motion::Still => next = Some(line),
            Motion::Rolling { until, pending, .. } => {
                if self.current.offset == line.offset {
                    self.current = line;
                } else if let Some(entry) = pending.iter_mut().find(|l| l.offset == line.offset) {
                    *entry = line;
                } else {
                    pending.truncate(1);
                    pending.push(line);
                }
                if now < *until {
                    return;
                }
                if now - *until > 0.25 {
                    next = pending.pop();
                } else if !pending.is_empty() {
                    next = Some(pending.remove(0));
                    rest = std::mem::take(pending);
                }
                self.motion = Motion::Still;
            }
        }
        if let Some(next) = next {
            let leaving = std::mem::replace(&mut self.current, next);
            self.motion = Motion::Rolling {
                leaving,
                until: now + 0.8,
                pending: rest,
            };
            self.position += 1;
            self.reel.set([0.0, -(self.position as f32) * UI.line_px()]);
        }
    }
}

pub(super) fn step(
    s: &dyn super::ops::WorkingOps,
    seen: Option<(&str, LiveActivity)>,
    detail: &Detail,
    now: f64,
    reset: bool,
) -> Option<String> {
    let mut state = s.working_state().latest.borrow_mut();
    let input = seen.and_then(|(session, activity)| {
        if activity != LiveActivity::Thinking
            || detail.placement(Category::Thinking) != Placement::Grouped
            || s.session_revert(session).is_some()
        {
            return None;
        }
        super::ops::with_transcript(s, session, |t| {
            let mut result = None;
            super::walk_trailing_thoughts(
                &t.messages,
                detail,
                s.is_session_executing(session),
                |msg, ord, body, streaming| {
                    if streaming && let Some(raw) = body.as_live_str() {
                        let body = raw.trim_end();
                        let offset = body.rfind(['\n', '\r']).map_or(0, |i| i + 1);
                        let start = body.ceil_char_boundary(offset.max(body.len().saturating_sub(2048)));
                        let text = body[start..].trim_start();
                        if !text.is_empty() {
                            result = Some((
                                format!("{session}/{msg}/{ord}"),
                                Line {
                                    offset,
                                    text: text.to_owned(),
                                },
                            ));
                        }
                    }
                    false
                },
            );
            result
        })
        .flatten()
    });
    let Some((source, line)) = input else {
        *state = Summary::Idle;
        return None;
    };
    if !reset
        && !s.reduced_motion()
        && !s.software_decorative_reduced()
        && let Summary::Showing(track) = &mut *state
        && track.source == source
    {
        track.update(line, now);
        return Some(format!("· {}", track.current.text));
    }
    let label = format!("· {}", line.text);
    *state = Summary::Showing(Box::new(Track {
        source,
        current: line,
        motion: Motion::Still,
        position: 0,
        reel: Live::new([0.0, 0.0]),
    }));
    Some(label)
}

pub(super) fn view<S: TimelineHost>(s: &S, p: &Pal, line: &str, lead: f32) -> El {
    let state = s.working_state().latest.borrow();
    let h = UI.line_px();
    let face = |words: &str, index: u32| {
        let w = rune::text::measure(words, &[], UI, None).0.ceil();
        row()
            .key(format!("line-{index}"))
            .pin(None, Some(index as f32 * h), Some(0.0), None)
            .w(w)
            .h(h)
            .center_y()
            .instant_changes()
            .child(text(words).font(UI).color(p.muted))
    };
    let mut strip = row().key("reel").pin(Some(0.0), Some(0.0), Some(0.0), None).h(h);
    let mut index = 0;
    if let Summary::Showing(track) = &*state
        && track.current.text == line
    {
        index = track.position;
        if let Motion::Rolling { leaving, .. } = &track.motion {
            strip = strip.child(face(&leaving.text, index - 1).a11y_hidden());
        }
        strip = strip.live_offset(
            track
                .reel
                .smooth_with(rune::Anim::new(rune::Curve::tween(0.3, rune::Easing::EASE_IN_OUT))),
        );
    }
    let width = rune::text::measure(line, &[], UI, None).0.ceil();
    row()
        .center_y()
        .shrink()
        .min_w(0.0)
        .gap(8.0)
        .ml(lead)
        .child(text("·").font(UI).color(p.muted))
        .child(
            row()
                .key("viewport")
                .w(width)
                .h(h)
                .shrink()
                .min_w(0.0)
                .clip_soft(0.0)
                .child(strip.child(face(line, index))),
        )
}
