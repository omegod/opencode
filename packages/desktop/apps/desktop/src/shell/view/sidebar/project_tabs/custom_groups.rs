//! Fork-owned custom groups for the classic project sidebar.
//!
//! The header, inline name field and context menu are copied and adapted from the official
//! sidebar sections UI so the classic sidebar owns its rendering and does not depend on upstream
//! section components. Group state and mutations use the shared sections document so the
//! existing "Add to group" behavior and storage stay compatible.

use super::*;
use crate::popup::{self, Item, Menu};
use crate::session_menu::Line;
use crate::tabs::sections::{self as sec, FIELD, SECTIONS, Section, naming};
use crate::view::sidebar::section_head;
use opencode_i18n::{plural, t};
use rune::{Key, PopupAnchor};

const H: f32 = 28.0;
const FIELD_H: f32 = 28.0;
const SLOT: f32 = 20.0;

pub(super) struct Visible {
    pub(super) section: Section,
    pub(super) uids: Vec<String>,
}

/// The custom groups the classic sidebar shows, each with its visible open, unpinned members.
pub(super) fn visible(s: &App) -> Vec<Visible> {
    let doc = sec::state(s).doc.sections.clone();
    let mut out = Vec::new();
    for section in doc {
        let mut uids = Vec::new();
        for uid in &section.members {
            let Some(index) = s.tab_at(uid) else { continue };
            let tab = &s.tabs[index];
            if s.tab_in_strip(tab) && !pins::holds(s, tab) {
                uids.push(uid.clone());
            }
        }
        if !uids.is_empty() {
            out.push(Visible { section, uids });
        }
    }
    out
}

pub(super) fn order(s: &App) -> Vec<String> {
    visible(s)
        .into_iter()
        .filter(|group| !group.section.collapsed)
        .flat_map(|group| group.uids)
        .collect()
}

pub(super) fn reorder(s: &mut App, from: &str, to: &str) {
    let doc = &sec::state(s).doc;
    let pos = |id: &str| doc.sections.iter().position(|group| group.id == id);
    let (Some(i), Some(j)) = (pos(from), pos(to)) else { return };
    if i == j {
        return;
    }
    sec::update(s, |doc| {
        if i >= doc.sections.len() || j >= doc.sections.len() {
            return;
        }
        let moved = doc.sections.remove(i);
        doc.sections.insert(j, moved);
    });
}

pub(super) fn reorder_member(s: &mut App, uid: &str, target: &str) {
    let Some(id) = sec::state(s).doc.section_of(uid).map(|section| section.id.clone()) else { return };
    sec::update(s, |doc| {
        let Some(section) = doc.get_mut(&id) else { return };
        let pos = |key: &str| section.members.iter().position(|member| member == key);
        let (Some(i), Some(j)) = (pos(uid), pos(target)) else { return };
        if i == j {
            return;
        }
        let moved = section.members.remove(i);
        section.members.insert(j, moved);
    });
}

pub(super) fn append(s: &App, p: &Pal, items: El, gesture: &Gesture, motion: Spring) -> El {
    let mut items = items;
    for group in visible(s) {
        let id = group.section.id.clone();
        let mut block = col()
            .key(format!("custom-group-block-{id}"))
            .w_full()
            .motion(motion)
            .child(header(s, p, &group.section));
        block = drag::place_custom_block(block, &id, gesture, p);
        if group.section.collapsed || drag::custom_lifted(gesture, &id) {
            items = items.child(block);
            continue;
        }
        items = items.child(block.child(
            col()
                .key(format!("custom-group-rows-{id}"))
                .w_full()
                .pt(drag::GAP)
                .gap(drag::GAP)
                .children(group.uids.into_iter().enumerate().map(|(i, uid)| {
                    let node = rows::session(s, p, uid.clone(), None).motion(motion);
                    drag::place_custom_row(node, i, &uid, gesture, p)
                })),
        ));
    }
    items
}

fn remove_button(p: &Pal, id: &str) -> El {
    let id = id.to_owned();
    row().key("remove")
        .role("button")
        .label_static(t!("rune.sections.remove"))
        .help(t!("rune.sections.remove"))
        .size(SLOT, SLOT)
        .center()
        .radius(4.0)
        .focus_inset(p)
        .hover(p.hover)
        .press(p.pressed)
        .on_press(move |s: &mut App, tx: &mut Tx| sec::remove_section(s, &id, tx))
        .child(icon(&ic::XMARK_SMALL, 14.0).color(p.icon_muted))
}

fn action_end_slot(p: &Pal, id: &str) -> El {
    let action = remove_button(p, id);
    let action = if session_view::style::hover_none() {
        action
    } else {
        action.group_opacity(0.0, 1.0)
    };
    el().key("end").size(SLOT, SLOT).child(action)
}

fn header(s: &App, p: &Pal, section: &Section) -> El {
    let st = sec::state(s);
    let collapsed = section.collapsed;
    let editing = st.naming.editing().filter(|(id, _)| *id == section.id).map(|(_, field)| field);
    let shell = || {
        section_head::motion(
            row().key(format!("custom-head-{}", section.id))
                .role("button")
                .label(section.name.clone())
                .expanded(!collapsed)
                .w_full()
                .h(H)
                .center_y()
                .radius(section_head::RADIUS)
                .focus_inset(p),
        )
    };
    if let Some(field) = editing {
        return shell().child(name_field(p, field, 6.0, section_head::RADIUS));
    }
    let id = section.id.clone();
    let node = shell()
        .pl(6.0)
        .gap(6.0)
        .child(text(section.name.clone()).font(ROW).color(p.faint).shrink().min_w(0.0))
        .child(
            icon(
                if collapsed {
                    &rune_kit::glyphs::TRIANGLE_RIGHT
                } else {
                    &rune_kit::glyphs::TRIANGLE_DOWN
                },
                10.0,
            )
            .color(p.icon_muted),
        )
        .child(el().grow(1.0))
        .child(section_head::tail(action_end_slot(p, &section.id)));
    wire_header_actions(node, &id)
}

fn wire_header_actions(node: El, id: &str) -> El {
    let (toggle_id, drag_id, rename_id, menu_id) = (id.to_owned(), id.to_owned(), id.to_owned(), id.to_owned());
    node.on_press(move |s: &mut App, tx: &mut Tx| {
        if matches!(&s.kernel.slots.get(&STATE).drag, Gesture::Dropped(key, at) if key == &toggle_id && tx.clock() - at < 0.1) {
            return;
        }
        sec::toggle(s, &toggle_id, tx)
    })
    .on_drag(move |s: &mut App, drag: &mut rune::Drag, tx: &mut Tx| drag::custom_group_drag(s, &drag_id, drag, tx))
    .on_double_press(move |s: &mut App, tx: &mut Tx| sec::start_rename(s, &rename_id, tx))
    .on_secondary_press(move |s: &mut App, press: rune::PointerPress, tx: &mut Tx| {
        header_menu(s, &menu_id, press.into(), tx)
    })
}

/// The inline name field, copied from the official section header.
fn name_field(p: &Pal, field: &rune::TextEdit, pad_x: f32, radius: f32) -> El {
    let input = session_view::style::field(field, section_head::LABEL.lh(20.0))
        .key(FIELD)
        .label(t!("rune.sections.name"))
        .placeholder(t!("rune.sections.name"), p.faint)
        .spellcheck(false)
        .single_line()
        .dir(rune::Direction::Auto)
        .truncate_fade()
        .w_full()
        .color(p.text)
        .caret(p.text, p.selection)
        .selection_style(p.field_selection)
        .on_edit_opt(|s: &mut App| s.kernel.slots.get_mut(&SECTIONS).naming.field_mut())
        .on_input_key(|s: &mut App, ev, tx| {
            if crate::undo::undo_chord(ev) == Some(false) {
                let untouched_create = sec::state(s)
                    .naming
                    .editing()
                    .is_some_and(|(id, f)| sec::state(s).naming.is_created(id) && f.history_len().0 == 0 && !f.is_composing());
                if untouched_create && sec::run_undo(s, false, tx) {
                    return true;
                }
                return false;
            }
            let event = match ev.key {
                Key::Enter => naming::Event::Commit,
                Key::Escape => naming::Event::Cancel,
                _ => return false,
            };
            sec::naming_step(s, event, tx);
            tx.blur();
            true
        });
    row().key("custom-name-field")
        .transition(rune::Transition::opacity().springs(rune::SpringPair::new(row_motion::GLIDE, Spring::new(0.08, 0.0))))
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .h(FIELD_H)
        .px(pad_x)
        .center_y()
        .radius(radius)
        .fill(p.hover)
        .box_shadow(Pal::ring_in(p.accent.alpha(0.5)))
        .child(input)
}

fn header_menu(s: &mut App, id: &str, at: PopupAnchor, tx: &mut Tx) {
    let Some(section) = sec::state(s).doc.get(id).cloned() else {
        return;
    };
    let open: Vec<String> = section.members.iter().filter(|u| s.tab(u).is_some()).cloned().collect();
    let menu = Menu::new(section.name.clone())
        .min_width(192.0)
        .item(Item::new("rename", t!("rune.sections.rename")))
        .item(Item::new(
            "toggle",
            if section.collapsed {
                t!("rune.sections.expand")
            } else {
                t!("rune.sections.collapse")
            },
        ))
        .item(Item::new("remove", t!("rune.sections.remove")))
        .separator()
        .item(Item::new("close", plural!("rune.sections.closeAll", open.len())).enabled(!open.is_empty()));
    tx.instant();
    let id = id.to_owned();
    popup::open(s, menu, at, tx, move |s: &mut App, picked, tx| {
        tx.instant();
        match picked {
            Some("rename") => sec::start_rename(s, &id, tx),
            Some("toggle") => sec::toggle(s, &id, tx),
            Some("remove") => sec::remove_section(s, &id, tx),
            Some("close") => sec::close_tabs(s, &open, tx),
            _ => {}
        }
    });
}

fn group_keys() -> Vec<String> {
    crate::keymap::Bind::GroupTabs.keycaps()
}

fn add_to(s: &App, uid: &str, keys: Vec<String>) -> Menu {
    let doc = &sec::state(s).doc;
    let own = doc.section_of(uid).map(|x| x.id.as_str());
    let mut sub = Menu::new(t!("rune.sections.addTo"))
        .min_width(164.0)
        .item(Item::new("sec:new", t!("rune.sections.new")).icon(&ic::PLUS).keycaps(keys));
    if !doc.sections.is_empty() {
        sub = sub.separator();
        for section in &doc.sections {
            sub = sub.item(
                Item::new(format!("sec:in:{}", section.id), section.name.clone())
                    .checked(own == Some(section.id.as_str())),
            );
        }
    }
    if own.is_some() {
        sub = sub.separator().item(Item::new("sec:out", t!("rune.sections.removeFrom")));
    }
    sub
}

pub(crate) fn active(s: &App) -> bool {
    s.settings.group_tabs_by_project == Some(true)
}

/// "Add to group" in a session's context menu while the classic grouped sidebar is active.
pub(crate) fn tab_menu_lines(s: &App, uid: &str) -> Vec<Line> {
    if !active(s) || s.tab(uid).is_none() {
        return Vec::new();
    }
    vec![Line::Sub {
        id: "sec:add".into(),
        title: t!("rune.sections.addTo").into(),
        enabled: true,
        menu: add_to(s, uid, group_keys()),
    }]
}

/// Runs the "Add to group" items added by [`tab_menu_lines`].
pub(crate) fn run_tab_menu(s: &mut App, uid: &str, id: &str, tx: &mut Tx) -> bool {
    if !active(s) || !id.starts_with("sec:") || s.tab(uid).is_none() {
        return false;
    }
    let uids = [uid.to_owned()];
    match id {
        "sec:new" => sec::create(s, &uids, tx),
        "sec:out" => sec::ungroup(s, &uids),
        _ => match id.strip_prefix("sec:in:") {
            Some(section) if sec::state(s).doc.section_of(uid).is_some_and(|x| x.id == section) => {}
            Some(section) => sec::move_to(s, &uids, section),
            None => return false,
        },
    }
    true
}
