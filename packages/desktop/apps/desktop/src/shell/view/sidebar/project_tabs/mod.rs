//! Fork sidebar. The official navigation preferences and sections document are independent.
use super::*;
use crate::projects::ProjectsHost;
use crate::tabs::pins;
use opencode_kit::servers::ServerKey;
use std::collections::HashMap;

mod actions;
mod drag;
mod menu;
use drag::{Gesture, draggable};
mod rows;

const STORE: &str = "fork.projectTabs";
const SERVER: &str = "classic-server:";
const PINNED: &str = "classic-pinned";
/// Rows (the `项目` disclosure, project names, session titles): 500, lighter than the official
/// `UI_MED` 530 the surrounding chrome uses.
pub(super) const ROW: TextStyle = TextStyle { weight: 500.0, ..UI_MED };
pub(crate) static STATE: opencode_kernel::Slot<State> = opencode_kernel::Slot::new();

#[derive(Default)]
pub(crate) struct State {
    folded: Vec<String>,
    groups: Vec<String>,
    tabs: Vec<String>,
    drag: Gesture,
    hovered: Option<String>,
}

pub(crate) fn restore(s: &mut App) {
    let ns = opencode_storage::window_namespace(&s.window.id);
    let saved = crate::storage::json(&ns, STORE);
    let strings = |key: &str| {
        saved
            .as_ref()
            .and_then(|v| v[key].as_array())
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str().map(str::to_owned))
            .collect::<Vec<_>>()
    };
    let mut folded = strings("folded");
    if saved.is_none()
        && let Some(old) = crate::storage::json(&ns, "tabs.projectGroups")
        && let Some(map) = old["collapsed"].as_object()
    {
        folded.extend(
            map.iter()
                .filter(|(_, on)| on.as_bool() == Some(true))
                .map(|(key, _)| key.clone()),
        );
    }
    *s.kernel.slots.get_mut(&STATE) = State {
        folded,
        groups: strings("groups"),
        tabs: strings("tabs"),
        drag: Gesture::Idle,
        hovered: None,
    };
}

fn save(s: &App) {
    if !s.persists() {
        return;
    }
    let st = s.kernel.slots.get(&STATE);
    crate::windows::store::save(
        &s.window,
        STORE,
        &serde_json::json!({"folded":st.folded,"groups":st.groups,"tabs":st.tabs}),
    );
}

fn folded(s: &App, key: &str) -> bool {
    s.kernel.slots.get(&STATE).folded.iter().any(|k| k == key)
}

fn toggle(s: &mut App, key: &str, tx: &mut Tx) {
    let list = &mut s.kernel.slots.get_mut(&STATE).folded;
    if let Some(i) = list.iter().position(|k| k == key) {
        list.remove(i);
    } else {
        list.push(key.to_owned());
    }
    save(s);
    tx.animated();
}

struct Group {
    id: String,
    name: String,
    server: ServerKey,
    directory: String,
    members: Vec<String>,
}

fn groups(s: &App) -> Vec<Group> {
    let st = s.kernel.slots.get(&STATE);
    let mut servers: HashMap<_, _> = crate::servers::registry::visible(s)
        .into_iter()
        .enumerate()
        .map(|(i, e)| (e.key(), i))
        .collect();
    let mut index = HashMap::new();
    let mut list = Vec::<Group>::new();
    for tab in s.tabs.iter().filter(|t| s.tab_in_strip(t) && !pins::holds(s, t)) {
        let face = crate::view::tab_strip::face(s, tab);
        let root = face.project.map_or(face.dir, |p| p.directory.as_str());
        let key = format!("{}\n{root}", tab.server.as_str());
        let i = *index.entry(key.clone()).or_insert_with(|| {
            let next = servers.len();
            servers.entry(tab.server.clone()).or_insert(next);
            list.push(Group {
                id: key,
                name: crate::view::project_or_dir(face.project, root),
                server: tab.server.clone(),
                directory: root.to_owned(),
                members: Vec::new(),
            });
            list.len() - 1
        });
        list[i].members.push(tab.uid());
    }
    list.sort_by_cached_key(|g| {
        let saved = if &g.server == crate::servers::runtime::active(s) {
            s.project_state().order.as_slice()
        } else {
            s.checkout.parked_project_order(&g.server)
        };
        (
            servers[&g.server],
            st.groups.iter().position(|id| *id == g.id).unwrap_or(usize::MAX),
            saved
                .iter()
                .position(|dir| opencode_kit::path::same(dir, &g.directory))
                .unwrap_or(usize::MAX),
        )
    });
    let rank: HashMap<_, _> = st.tabs.iter().enumerate().map(|(i, uid)| (uid, i)).collect();
    for g in &mut list {
        g.members.sort_by_key(|uid| rank.get(uid).copied().unwrap_or(usize::MAX));
    }
    list
}

fn reorder(s: &mut App, from: &str, to: &str) {
    let mut list = groups(s);
    let pos = |id: &str| list.iter().position(|g| g.id == id);
    let (Some(i), Some(j)) = (pos(from), pos(to)) else { return };
    if i == j || list[i].server != list[j].server {
        return;
    }
    let item = list.remove(i);
    list.insert(j, item);
    s.kernel.slots.get_mut(&STATE).groups = list.into_iter().map(|g| g.id).collect();
    save(s);
}

fn pinned(s: &App) -> Vec<pins::PinRef> {
    pins::visible_items(s)
        .into_iter()
        .flat_map(|item| match item {
            pins::PinItem::Session(r) => vec![r],
            pins::PinItem::Group(g) => g.sessions,
        })
        .collect()
}

pub(crate) fn order(s: &App) -> Vec<String> {
    let mut out = Vec::new();
    if !folded(s, PINNED) {
        out.extend(pinned(s).iter().map(|r| r.uid()));
    }
    for g in groups(s) {
        if !folded(s, &format!("{SERVER}{}", g.server.as_str())) && !folded(s, &g.id) {
            out.extend(g.members);
        }
    }
    out
}

pub(super) fn view(s: &App, p: &Pal, top: f32, peek: bool) -> El {
    let chrome = chrome();
    let settings = s.settings_open();
    let home = *s.route == Route::Home && *s.gestures.home_open && !settings;
    let auto = *s.route == Route::Automations && !settings;
    let gesture = &s.kernel.slots.get(&STATE).drag;
    let motion = if *s.appearance_state.reduced_motion {
        Spring::NONE
    } else {
        row_motion::GLIDE
    };
    let mut items = col()
        .key("project-items")
        .w_full()
        .gap(drag::GAP)
        .pb(12.0 + gesture.reserve())
        .motion(motion);
    let pins = pinned(s);
    if !pins.is_empty() {
        items = items.child(actions::disclosure(s, p, PINNED.into(), t!("sidebar.recent.pin").into()).w_full());
        if !folded(s, PINNED) {
            items = items.children(pins.into_iter().map(|r| rows::session(s, p, r.uid(), Some(r))));
        }
    }
    let list = groups(s);
    let registry: Vec<_> = crate::servers::registry::visible(s).into_iter().map(|e| e.key()).collect();
    // With zero or one server represented, the single heading offers every server's projects.
    let mut servers: Vec<_> = registry.iter().filter(|server| list.iter().any(|g| g.server == **server)).cloned().collect();
    for g in &list {
        if !servers.contains(&g.server) {
            servers.push(g.server.clone());
        }
    }
    if servers.is_empty() {
        servers.push(registry.first().unwrap_or_else(|| crate::servers::runtime::active(s)).clone());
    }
    let single = servers.len() == 1;
    for server in servers {
        items = items.child(actions::heading(s, p, server.as_str(), single).mt(8.0).motion(motion));
        if folded(s, &format!("{SERVER}{}", server.as_str())) {
            continue;
        }
        for g in list.iter().filter(|g| g.server == server) {
            items = items.child(drag::block(s, p, g, gesture, motion));
        }
    }
    let scroll = session_view::scroller::scroller("fork-project-scroll").build::<App>(
        p,
        col()
            .w_full()
            .grow(1.0)
            .shrink()
            .min_h(0.0)
            .scroll_fade(rune::ScrollFade::feather(24.0).blur(2.0))
            .scroll_margin(24.0),
        items,
    );
    col()
        .key("fork-project-sidebar")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .pt(top)
        .pl(INSET_START)
        .pr(INSET_END + if peek { GAP_ROOM } else { 0.0 })
        .pb(10.0)
        .children(
            chrome
                .sidebar_header()
                .then(|| native_header(s, p, chrome.lights_end, crate::plugin_host::sidebar_header_slots(s, p))),
        )
        .child(
            col()
                .key("project-actions")
                .w_full()
                .gap(4.0)
                .mb(12.0)
                .children(actions::actions(p, home, auto, settings)),
        )
        .child(scroll)
}
