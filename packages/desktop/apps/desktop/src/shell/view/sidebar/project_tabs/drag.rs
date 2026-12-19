//! Keep layout in its original order until release. Hit testing never reads animated positions.
use super::*;

pub(super) const HEIGHT: f32 = 28.0;
pub(super) const GAP: f32 = 4.0;
const PITCH: f32 = HEIGHT + GAP;
const SLOP: f32 = 4.0;

#[derive(Clone, Copy)]
pub(super) enum Kind {
    Project,
    Session,
}

#[derive(Default)]
pub(super) enum Gesture {
    #[default]
    Idle,
    Project(Box<Sort>),
    Session(String, f32),
    Dropped(String, f64),
}

pub(super) struct Sort {
    // Each stop is a possible top edge of the lifted header, relative to the press.
    stops: Vec<(String, f32)>,
    from: usize,
    to: usize,
    dy: f32,
    reserve: f32,
}

impl Sort {
    fn start(s: &App, id: &str) -> Option<Self> {
        let list = groups(s);
        let source = list.iter().find(|g| g.id == id)?;
        let height = |g: &Group| {
            if folded(s, &g.id) {
                0.0
            } else {
                PITCH * g.members.len() as f32
            }
        };
        let reserve = height(source);
        let mut y = 0.0;
        let mut stops = Vec::new();
        let peers: Vec<_> = list.iter().filter(|g| g.server == source.server).collect();
        let from = peers.iter().position(|g| g.id == id)?;
        // Moving up inserts before the neighbour, moving down inserts after it.
        for (i, g) in peers.into_iter().enumerate() {
            let span = PITCH + height(g);
            if i > from {
                y += span;
            }
            stops.push((g.id.clone(), y));
            if i < from {
                y += span;
            }
        }
        let origin = stops[from].1;
        for (_, pos) in &mut stops {
            *pos -= origin;
        }
        Some(Self {
            stops,
            from,
            to: from,
            dy: 0.0,
            reserve,
        })
    }

    fn update(&mut self, dy: f32) {
        self.dy = dy.clamp(self.stops[0].1, self.stops[self.stops.len() - 1].1);
        let midpoint = |i: usize| (self.stops[i].1 + self.stops[i + 1].1) * 0.5;
        while self.to + 1 < self.stops.len() && self.dy > midpoint(self.to) + SLOP {
            self.to += 1;
        }
        while self.to > 0 && self.dy < midpoint(self.to - 1) - SLOP {
            self.to -= 1;
        }
    }

    fn shift(&self, id: &str) -> f32 {
        let Some(i) = self.stops.iter().position(|(key, _)| key == id) else {
            return 0.0;
        };
        if self.from < i && i <= self.to {
            -PITCH
        } else if self.to <= i && i < self.from {
            PITCH
        } else {
            0.0
        }
    }
}

enum Event {
    Down,
    StartProject(Sort),
    StartSession(String),
    Move(f32),
    End { cancelled: bool, at: f64 },
}

enum Effect {
    None,
    Animate,
    Project(String, String),
    Session(String, f32),
}

impl Gesture {
    // Keep the scroll range stable when a large project collapses near the bottom.
    pub(super) fn reserve(&self) -> f32 {
        match self {
            Self::Project(sort) => sort.reserve,
            _ => 0.0,
        }
    }

    fn step(&mut self, event: Event) -> Effect {
        match event {
            Event::Down => *self = Self::Idle,
            Event::StartProject(sort) => *self = Self::Project(Box::new(sort)),
            Event::StartSession(id) => *self = Self::Session(id, 0.0),
            Event::Move(dy) => match self {
                Self::Project(sort) => {
                    sort.update(dy);
                    return Effect::Animate;
                }
                Self::Session(_, offset) => {
                    *offset = dy;
                    return Effect::Animate;
                }
                _ => {}
            },
            Event::End { cancelled, at } => {
                let (id, effect) = match self {
                    Self::Project(sort) => {
                        let id = sort.stops[sort.from].0.clone();
                        let target = sort.stops[sort.to].0.clone();
                        (id.clone(), Effect::Project(id, target))
                    }
                    Self::Session(id, dy) => (id.clone(), Effect::Session(id.clone(), *dy)),
                    _ => return Effect::None,
                };
                *self = Self::Dropped(id, at);
                return if cancelled { Effect::Animate } else { effect };
            }
        }
        Effect::None
    }
}

pub(super) fn block(s: &App, p: &Pal, g: &Group, gesture: &Gesture, motion: Spring) -> El {
    let mut block = col().key(format!("project-block-{}", g.id)).w_full().motion(motion);
    let mut lifted = false;
    if let Gesture::Project(sort) = gesture {
        lifted = sort.stops[sort.from].0 == g.id;
        block = if lifted {
            block
                .raise()
                .radius(6.0)
                .fill(p.bg_base)
                .box_shadow(Shadow {
                    y: 2.0,
                    blur: 8.0,
                    color: p.shadow,
                    ..Shadow::default()
                })
                .offset(0.0, sort.dy)
                .offset_motion(rune::Anim::INSTANT)
        } else {
            block.offset(0.0, sort.shift(&g.id))
        };
    }
    let open = !lifted && !folded(s, &g.id);
    let block = block.child(rows::project(s, p, g, open));
    if !open {
        return block;
    }
    block.child(
        col()
            .key("sessions")
            .pt(GAP)
            .gap(GAP)
            .w_full()
            .motion(motion)
            .transition(row_motion::fold(*s.appearance_state.reduced_motion))
            .children(g.members.iter().map(|uid| rows::session(s, p, uid.clone(), None))),
    )
}

pub(super) fn draggable(s: &App, id: String, node: El, kind: Kind, click: fn(&mut App, &str, &mut Tx)) -> El {
    let node = match &s.kernel.slots.get(&STATE).drag {
        Gesture::Session(key, dy) if key == &id => node.offset(0.0, *dy).raise().instant_changes(),
        _ => node,
    };
    let key = id.clone();
    node.on_press(move |s: &mut App, tx: &mut Tx| {
        if matches!(&s.kernel.slots.get(&STATE).drag, Gesture::Dropped(k, at) if k == &key && tx.clock() - at < 0.1) {
            return;
        }
        click(s, &key, tx);
    })
    .on_drag(move |s: &mut App, d: &mut rune::Drag, tx: &mut Tx| {
        if tx.button() != rune::PointerButton::Primary {
            return;
        }
        let event = match d.phase {
            rune::Phase::Down => Event::Down,
            rune::Phase::Move => {
                if matches!(s.kernel.slots.get(&STATE).drag, Gesture::Idle) {
                    if d.dy.abs() < SLOP {
                        return;
                    }
                    let start = match kind {
                        Kind::Project => {
                            let Some(sort) = Sort::start(s, &id) else { return };
                            Event::StartProject(sort)
                        }
                        Kind::Session => Event::StartSession(id.clone()),
                    };
                    s.kernel.slots.get_mut(&STATE).drag.step(start);
                }
                Event::Move(d.dy)
            }
            rune::Phase::Up => Event::End {
                cancelled: d.cancelled(),
                at: tx.clock(),
            },
        };
        match s.kernel.slots.get_mut(&STATE).drag.step(event) {
            Effect::None => return,
            Effect::Animate => {}
            Effect::Project(from, to) => reorder(s, &from, &to),
            Effect::Session(uid, dy) => {
                let mut list = groups(s);
                let Some(g) = list.iter_mut().find(|g| g.members.contains(&uid)) else {
                    return;
                };
                let Some(i) = g.members.iter().position(|u| *u == uid) else {
                    return;
                };
                let j = i
                    .saturating_add_signed((dy / PITCH).round() as isize)
                    .min(g.members.len() - 1);
                g.members.remove(i);
                g.members.insert(j, uid);
                s.kernel.slots.get_mut(&STATE).tabs = list.into_iter().flat_map(|g| g.members).collect();
                save(s);
            }
        }
        tx.animated();
    })
}
