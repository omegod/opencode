//! The grouped sidebar shows all pins in one section with its own saved disclosure.
use super::{App, El, Pal, actions, folded, rows};
use crate::tabs::pins::{self, PinItem, PinRef};
use opencode_i18n::t;

const PINNED: &str = "classic-pinned";

fn sessions(s: &App) -> impl Iterator<Item = PinRef> {
    pins::visible_items(s).into_iter().flat_map(|item| match item {
        PinItem::Session(r) => vec![r],
        PinItem::Group(g) => g.sessions,
    })
}

pub(super) fn order(s: &App) -> Vec<String> {
    if folded(s, PINNED) {
        return Vec::new();
    }
    sessions(s).map(|r| r.uid()).collect()
}

pub(super) fn append(s: &App, p: &Pal, items: El) -> El {
    let mut pins = sessions(s).peekable();
    if pins.peek().is_none() {
        return items;
    }
    let items = items.child(actions::disclosure(s, p, PINNED.into(), t!("sidebar.recent.pin").into()).w_full());
    if folded(s, PINNED) {
        return items;
    }
    items.children(pins.map(|r| rows::session(s, p, r.uid(), Some(r))))
}
