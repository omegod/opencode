//! Keep layout in its original order until release. Hit testing never reads animated positions.
use super::*;

pub(super) const HEIGHT: f32 = 28.0;
pub(super) const GAP: f32 = 4.0;
const PITCH: f32 = HEIGHT + GAP;
const SLOP: f32 = 4.0;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Kind {
    Project,
    CustomGroup,
    Session,
}

#[derive(Default)]
pub(super) enum Gesture {
    #[default]
    Idle,
    Sorting(Kind, Box<Sort>),
    Dropped(String, f64),
}

pub(super) struct Sort {
    // Each stop is a possible top edge of the lifted row, relative to the press.
    stops: Vec<(String, f32)>,
    from: usize,
    to: usize,
    dy: f32,
    reserve: f32,
}

impl Sort {
    fn start(s: &App, kind: Kind, id: &str) -> Option<Self> {
        if let Kind::CustomGroup = kind {
            let list = custom_groups::visible(s);
            let from = list.iter().position(|g| g.section.id == id)?;
            let height = |g: &custom_groups::Visible| {
                if g.section.collapsed {
                    0.0
                } else {
                    PITCH * g.uids.len() as f32
                }
            };
            let reserve = height(&list[from]);
            let mut y = 0.0;
            let mut stops = Vec::new();
            for (i, g) in list.iter().enumerate() {
                let span = PITCH + height(g);
                if i > from {
                    y += span;
                }
                stops.push((g.section.id.clone(), y));
                if i < from {
                    y += span;
                }
            }
            let origin = stops[from].1;
            for (_, pos) in &mut stops {
                *pos -= origin;
            }
            return Some(Self { stops, from, to: from, dy: 0.0, reserve });
        }
        let list = groups(s);
        if let Kind::Session = kind {
            let (members, from) = list.into_iter().find_map(|g| {
                let from = g.members.iter().position(|uid| uid == id)?;
                Some((g.members, from))
            }).or_else(|| {
                custom_groups::visible(s).into_iter().find_map(|g| {
                    let from = g.uids.iter().position(|uid| uid == id)?;
                    Some((g.uids, from))
                })
            })?;
            let stops = members.into_iter().enumerate()
                .map(|(i, uid)| (uid, (i as f32 - from as f32) * PITCH))
                .collect();
            return Some(Self { stops, from, to: from, dy: 0.0, reserve: 0.0 });
        }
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

    fn place(&self, node: El, i: usize, p: &Pal) -> El {
        if i == self.from {
            return node.raise().radius(6.0).fill(p.bg_base)
                .box_shadow(Shadow { y: 2.0, blur: 8.0, color: p.shadow, ..Shadow::default() })
                .offset(0.0, self.dy).offset_motion(rune::Anim::INSTANT);
        }
        if self.from < i && i <= self.to {
            node.offset(0.0, -PITCH)
        } else if self.to <= i && i < self.from {
            node.offset(0.0, PITCH)
        } else {
            node
        }
    }

    fn custom_block(&self, node: El, id: &str, p: &Pal) -> El {
        let Some(i) = self.stops.iter().position(|(gid, _)| gid == id) else { return node };
        self.place(node, i, p)
    }

    fn row(&self, node: El, i: usize, p: &Pal) -> El {
        if self.stops.get(i).is_none() {
            return node;
        }
        self.place(node, i, p)
    }
}

enum Event {
    Down,
    Start(Kind, Sort),
    Move(f32),
    End { cancelled: bool, at: f64 },
}

enum Effect {
    None,
    Animate,
    Reorder(Kind, String, String),
}

impl Gesture {
    // Keep the scroll range stable when a large project collapses near the bottom.
    pub(super) fn reserve(&self) -> f32 {
        match self {
            Self::Sorting(_, sort) => sort.reserve,
            _ => 0.0,
        }
    }

    fn step(&mut self, event: Event) -> Effect {
        match event {
            Event::Down => *self = Self::Idle,
            Event::Start(kind, sort) => *self = Self::Sorting(kind, Box::new(sort)),
            Event::Move(dy) => {
                if let Self::Sorting(_, sort) = self {
                    sort.update(dy);
                    return Effect::Animate;
                }
            }
            Event::End { cancelled, at } => {
                let Self::Sorting(kind, sort) = self else { return Effect::None };
                let id = sort.stops[sort.from].0.clone();
                let effect = if cancelled || sort.from == sort.to {
                    Effect::Animate
                } else {
                    Effect::Reorder(*kind, id.clone(), sort.stops[sort.to].0.clone())
                };
                *self = Self::Dropped(id, at);
                return effect;
            }
        }
        Effect::None
    }
}

pub(super) fn block(s: &App, p: &Pal, g: &Group, gesture: &Gesture, motion: Spring) -> El {
    let mut block = col().key(format!("project-block-{}", g.id)).w_full().motion(motion);
    let mut lifted = false;
    if let Gesture::Sorting(Kind::Project, sort) = gesture
        && let Some(i) = sort.stops.iter().position(|(id, _)| id == &g.id)
    {
        lifted = i == sort.from;
        block = sort.place(block, i, p);
    }
    let open = !lifted && !folded(s, &g.id);
    let block = block.child(rows::project(p, g, open));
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
            .children(g.members.iter().enumerate().map(|(i, uid)| {
                let node = rows::session(s, p, uid.clone(), None).motion(motion);
                match gesture {
                    Gesture::Sorting(Kind::Session, sort) if sort.stops.get(i).is_some_and(|(id, _)| id == uid) => sort.place(node, i, p),
                    _ => node,
                }
            })),
    )
}

pub(super) fn place_custom_block(node: El, id: &str, gesture: &Gesture, p: &Pal) -> El {
    match gesture {
        Gesture::Sorting(Kind::CustomGroup, sort) => sort.custom_block(node, id, p),
        _ => node,
    }
}

pub(super) fn custom_lifted(gesture: &Gesture, id: &str) -> bool {
    match gesture {
        Gesture::Sorting(Kind::CustomGroup, sort) => {
            sort.stops.get(sort.from).is_some_and(|(from, _)| from == id)
        }
        _ => false,
    }
}

pub(super) fn place_custom_row(node: El, index: usize, uid: &str, gesture: &Gesture, p: &Pal) -> El {
    match gesture {
        Gesture::Sorting(Kind::Session, sort) if sort.stops.get(index).is_some_and(|(id, _)| id == uid) => {
            sort.row(node, index, p)
        }
        _ => node,
    }
}

fn finish(s: &mut App, event: Event, tx: &mut Tx) {
    match s.kernel.slots.get_mut(&STATE).drag.step(event) {
        Effect::None => return,
        Effect::Animate => {}
        Effect::Reorder(Kind::Project, from, to) => reorder(s, &from, &to),
        Effect::Reorder(Kind::CustomGroup, from, to) => custom_groups::reorder(s, &from, &to),
        Effect::Reorder(Kind::Session, uid, target) => {
            let mut list = groups(s);
            if let Some(g) = list.iter_mut().find(|g| g.members.contains(&uid)) {
                let pos = |id: &str| g.members.iter().position(|u| u == id);
                let (Some(i), Some(j)) = (pos(&uid), pos(&target)) else { return };
                g.members.remove(i);
                g.members.insert(j, uid);
                s.kernel.slots.get_mut(&STATE).tabs = list.into_iter().flat_map(|g| g.members).collect();
                save(s);
            } else {
                custom_groups::reorder_member(s, &uid, &target);
            }
        }
    }
    tx.animated();
}

pub(super) fn custom_group_drag(s: &mut App, id: &str, d: &mut rune::Drag, tx: &mut Tx) {
    if tx.button() != rune::PointerButton::Primary {
        return;
    }
    let id = id.to_owned();
    let event = match d.phase {
        rune::Phase::Down => Event::Down,
        rune::Phase::Move => {
            if matches!(s.kernel.slots.get(&STATE).drag, Gesture::Idle) {
                if d.dy.abs() < SLOP {
                    return;
                }
                let Some(sort) = Sort::start(s, Kind::CustomGroup, &id) else { return };
                s.kernel.slots.get_mut(&STATE).drag.step(Event::Start(Kind::CustomGroup, sort));
            }
            Event::Move(d.dy)
        }
        rune::Phase::Up => Event::End {
            cancelled: d.cancelled(),
            at: tx.clock(),
        },
    };
    finish(s, event, tx);
}

pub(super) fn draggable(id: String, node: El, kind: Kind, click: fn(&mut App, &str, &mut Tx)) -> El {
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
                    let Some(sort) = Sort::start(s, kind, &id) else { return };
                    s.kernel.slots.get_mut(&STATE).drag.step(Event::Start(kind, sort));
                }
                Event::Move(d.dy)
            }
            rune::Phase::Up => Event::End {
                cancelled: d.cancelled(),
                at: tx.clock(),
            },
        };
        finish(s, event, tx);
    })
}
