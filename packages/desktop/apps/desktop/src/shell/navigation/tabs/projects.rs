//! Project membership is a projection of open tabs, independent of manual groups.
use super::{GroupsDoc, GROUP_HEAD, GROUP_HDR_H};
use crate::{App, projects::ProjectsHost, shell::navigation, tabs::pins::PinColor};
use navigation::groups::NavGroup;
use opencode_ui::{focus::FocusExt, palette::Pal, popup::{Item, Menu}};
use rune::{Drag, El, Phase, Tx, icon, row, spacer, text};
use rune_theme_opencode::icons as ic;
use std::cell::RefCell;

thread_local! {
    static RECTS: RefCell<std::collections::HashMap<String, [f32; 4]>> = RefCell::new(std::collections::HashMap::new());
    static DRAG: RefCell<Option<(String, f32, bool)>> = const { RefCell::new(None) };
}

fn note_rect(id: &str, rect: [f32; 4]) {
    RECTS.with_borrow_mut(|m| { m.insert(id.to_owned(), rect); });
}

/// Drops the click that ends a drag instead of letting it collapse the group.
fn drag_swallowed() -> bool {
    let moved = DRAG.with_borrow(|d| d.as_ref().is_some_and(|(_, _, moved)| *moved));
    if moved { DRAG.with_borrow_mut(|d| *d = None); }
    moved
}

fn drag(s: &mut App, id: &str, d: &mut Drag, tx: &mut Tx) {
    let Some((head, dir)) = id.split_once('\n') else { return };
    let Some(server) = head.strip_prefix("project:") else { return };
    if d.phase == Phase::Down {
        DRAG.with_borrow_mut(|state| *state = Some((id.to_owned(), 0.0, false)));
        return;
    }
    let current = DRAG.with_borrow(|state| state.as_ref().filter(|(key, ..)| key == id).cloned());
    let Some((_, _, moved)) = current else { return };
    if d.phase == Phase::Move {
        if !moved && d.dx.hypot(d.dy) < 4.0 { return; }
        DRAG.with_borrow_mut(|state| { if let Some(v) = state.as_mut() { *v = (id.to_owned(), d.dy, true); } });
        let Some(doc) = groups(s) else { return };
        if server != crate::servers::runtime::active(s).as_str() { return; }
        let scoped: Vec<&NavGroup> = doc.groups.iter().filter(|g| g.id.starts_with(&format!("project:{server}\n"))).collect();
        let Some(own_scoped) = scoped.iter().position(|g| g.id == id) else { return };
        let rects = RECTS.with_borrow(|m| m.clone());
        let own_rect = rects.get(id).copied().unwrap_or([0.0, 0.0, 0.0, 0.0]);
        let pointer = own_rect[1] + own_rect[3] / 2.0 + d.dy;
        let target = scoped.iter().enumerate().filter(|(i, g)| *i != own_scoped
            && rects.get(&g.id).is_some_and(|r| r[1] + r[3] / 2.0 < pointer)).map(|(i, _)| i).max().unwrap_or(0);
        if target == own_scoped { return; }
        let full: Vec<String> = scoped.iter().filter_map(|g| g.id.split_once('\n').map(|(_, dir)| dir.to_owned())).collect();
        opencode_feature_projects::move_project_order(s, dir, target, &full);
        tx.animated();
    } else if d.phase == Phase::Up {
        DRAG.with_borrow_mut(|state| { if let Some(v) = state.as_mut() { v.2 = moved || d.cancelled(); } });
    }
}

pub(super) fn groups(s: &App) -> Option<GroupsDoc> {
    if !s.settings.group_tabs_by_project.unwrap_or(false)
        || s.settings.new_navigation.tab_position == crate::settings::new_navigation::TabPosition::Top {
        return None;
    }
    let input = navigation::cached_or_collect_input(s);
    let order = s.project_state().order.to_vec();
    let mut doc = GroupsDoc::default();
    let mut ranks = std::collections::HashMap::new();
    for tab in s.tabs.iter().filter(|t| s.tab_in_strip(t)) {
        let local = &tab.server == crate::servers::runtime::active(s);
        let info = local.then(|| s.session_untracked(&tab.id)).flatten();
        let dir = info.map_or(tab.directory.as_str(), |i| i.directory.as_str());
        let parked = (!local).then(|| s.checkout.parked_project_for_dir(&tab.server, None, dir)).flatten();
        let project = if local { info.and_then(|i| s.project_for_session(i)).or_else(|| s.project_at(dir)) } else { parked.as_ref() };
        let root = project.map_or(dir, |p| p.directory.as_str());
        let id = format!("project:{}\n{root}", tab.server.as_str());
        doc.membership.insert(tab.uid(), id.clone());
        if ranks.contains_key(&id) { continue; }
        let server = input.servers.iter().position(|v| v.key == tab.server);
        let rank = project.and_then(|p| order.iter().position(|w| opencode_kit::path::same(w, &p.directory)
            || opencode_servers::home::same_directory_key(w) == opencode_servers::home::same_directory_key(&p.directory)))
            .or_else(|| project.and_then(|p| input.projects.iter().position(|v| v.server == tab.server && &*v.id == p.id.as_str())));
        ranks.insert(id.clone(), (server.unwrap_or(usize::MAX), rank.unwrap_or(usize::MAX)));
        let mut name = crate::view::project_or_dir(project, root);
        if input.servers.len() > 1 && let Some(i) = server {
            name = format!("{} · {name}", input.servers[i].name);
        }
        doc.groups.push(NavGroup { id, name, color: PinColor::Gray });
    }
    doc.groups.sort_by_key(|g| ranks[&g.id]);
    Some(doc)
}

pub(super) fn header(s: &App, p: &Pal, g: &NavGroup, indices: &[usize], collapsed: bool, gap: f32) -> El {
    let server = s.tabs[indices[0]].server.clone();
    let dir = g.id.split_once('\n').unwrap().1.to_owned();
    let key = format!("tabgroup:{}", g.id);
    let uids: Vec<_> = indices.iter().map(|i| s.tabs[*i].uid()).collect();
    let menu_server = server.clone();
    let menu_dir = dir.clone();
    let menu_gid = g.id.clone();
    let drag_id = g.id.clone();
    let layout_id = g.id.clone();
    row().key(format!("nav-tabgrp-hdr-row-{}", g.id)).w_full().h(GROUP_HDR_H).mt(gap).center_y().gap(6.0).px(8.0)
        .child(row().role("button").label(g.name.clone()).expanded(!collapsed).grow(1.0).min_w(0.0).h_full().center_y().gap(6.0)
            .hover(p.hover).radius(4.0).focus_inset(p)
            .on_press(move |s: &mut App, tx: &mut Tx| {
                if drag_swallowed() { return; }
                tx.instant();
                let c = &mut navigation::state_mut(s).collapsed;
                if !c.remove(&key) { c.insert(key.clone()); }
                let map: serde_json::Map<_, _> = c.iter().filter_map(|k| k.strip_prefix("tabgroup:project:").map(|id| (id.to_owned(), true.into()))).collect();
                crate::storage::set_json(&opencode_storage::window_namespace(&s.window.id), "tabs.projectGroups", &serde_json::json!({"collapsed": map}));
            })
            .on_secondary_press(move |s: &mut App, press, tx| {
                let server = menu_server.clone();
                let dir = menu_dir.clone();
                let gid = menu_gid.clone();
                let keys = uids.clone();
                let menu = Menu::new(opencode_i18n::t!("navigation.group.options"))
                    .item(Item::new("edit", opencode_i18n::t!("common.edit")))
                    .item(Item::new("sessions", opencode_i18n::t!("rune.projectTabs.sessions")))
                    .item(Item::new("up", opencode_i18n::t!("rune.projectTabs.moveUp")))
                    .item(Item::new("down", opencode_i18n::t!("rune.projectTabs.moveDown")))
                    .item(Item::new("close", opencode_i18n::t!("common.close")));
                crate::popup::open(s, menu, press, tx, move |s: &mut App, picked, tx| {
                    if picked == Some("close") { s.close_tabs_bulk(&keys, tx); return; }
                    if picked.is_none() { return; }
                    if picked == Some("up") || picked == Some("down") {
                        let Some(doc) = groups(s) else { return };
                        let Some(own) = doc.groups.iter().position(|g| g.id == gid.as_str()) else { return };
                        let target = if picked == Some("up") { own.checked_sub(1) } else { Some(own + 1).filter(|i| *i < doc.groups.len()) };
                        let Some(target) = target else { return };
                        let full: Vec<String> = doc.groups.iter().filter_map(|g| g.id.split_once('\n').map(|(_, d)| d.to_owned())).collect();
                        opencode_feature_projects::move_project_order(s, dir.as_str(), target, &full);
                        tx.animated();
                        return;
                    }
                    s.switch_server(&server);
                    let Some(id) = s.project_at(&dir).map(|p| p.id.to_string()) else { return };
                    if picked == Some("edit") { s.open_project_settings(&server, &id, tx); }
                    else { s.go_home(tx); if s.home_selected_id().as_deref() != Some(&id) { s.toggle_home_project(&id, tx); } }
                });
            })
            .child(icon(&ic::FOLDER, 16.0).color(if collapsed { p.icon_muted } else { p.text }))
            .child(text(g.name.clone()).font(GROUP_HEAD).color(p.text).truncate()).child(spacer())
            .child(text(indices.len().to_string()).font(GROUP_HEAD).color(p.muted)))
        .child(row().role("button").label(opencode_i18n::t!("rune.projectTabs.new")).size(22.0, 22.0).center().radius(4.0).hover(p.hover).focus_inset(p)
            .on_press(move |s: &mut App, tx: &mut Tx| s.open_draft_in(&server, &dir, tx))
            .child(icon(&ic::PLUS, 16.0).color(p.icon_muted)))
        .on_layout_tx(move |_s: &mut App, rect: [f32; 4], tx: &mut Tx| {
            tx.live_only();
            note_rect(&layout_id, rect);
        })
        .on_drag(move |s: &mut App, d: &mut Drag, tx: &mut Tx| drag(s, &drag_id, d, tx))
}
