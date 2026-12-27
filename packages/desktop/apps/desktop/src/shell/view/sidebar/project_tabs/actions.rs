use super::*;
use crate::keymap::Bind;
use crate::popup::{self, Item, Menu, MenuButton as _};
use opencode_i18n::t;
use opencode_kit::servers::ServerKey;

pub(crate) fn actions(p: &Pal, home: bool, auto: bool, settings: bool) -> Vec<El> {
    let button = |key: &'static str, glyph: &'static Icon, name: &'static str, bind: Option<Bind>, active: bool| {
        row()
            .key(key)
            .role("button")
            .label_static(name)
            .w_full()
            .h(28.0)
            .pl(6.0)
            .pr(8.0)
            .gap(6.0)
            .center_y()
            .radius(6.0)
            .focus_inset(p)
            .hover(p.hover)
            .press(p.pressed)
            .fill(if active { p.pressed } else { Color::TRANSPARENT })
            .child(icon(glyph, 16.0).color(p.text))
            .child(
                text(name)
                    .font(TextStyle::new(13.0, 500.0).lh(16.0))
                    .color(p.text)
                    .grow(1.0)
                    .shrink()
                    .min_w(0.0),
            )
            .children(bind.map(|b| {
                text(b.keycaps().join(""))
                    .font(TextStyle::new(11.0, 440.0).lh(14.0))
                    .color(p.faint)
            }))
    };
    vec![
        button("home", &pinned_area::SESSIONS_STACK, t!("home.title"), Some(Bind::Home), home).on_press(|s: &mut App, tx: &mut Tx| {
            s.toggle_home(tx);
        }),
        button("new", &ic::EDIT, t!("command.session.new"), Some(Bind::TabNew), false)
            .preserve_focus_on_press(true)
            .on_press(|s: &mut App, tx: &mut Tx| s.new_session(tx))
            .on_secondary_press(|s: &mut App, press, tx| crate::recently_closed::open(s, press, tx)),
        button(
            "search",
            &ic::MAGNIFYING_GLASS,
            t!("command.session.search"),
            Some(Bind::SessionSearch),
            false,
        )
        .on_press(|s: &mut App, tx: &mut Tx| {
            s.close_settings();
            s.open_session_search(tx)
        }),
        button(
            "vertical-tabs-automations",
            &crate::automations::CLOCK,
            t!("automations.title"),
            None,
            auto,
        )
        .on_press(|s: &mut App, tx: &mut Tx| crate::automations::toggle(s, tx)),
        button(
            "classic-settings",
            &ic::SETTINGS_GEAR,
            t!("sidebar.settings"),
            Some(Bind::Settings),
            settings,
        )
        .on_press(|s: &mut App, tx: &mut Tx| s.toggle_settings(tx)),
    ]
}

pub(crate) fn disclosure(s: &App, p: &Pal, key: String, label: String) -> El {
    let open = !folded(s, &key);
    row()
        .key(key.clone())
        .role("button")
        .label(label.clone())
        .expanded(open)
        .gap(6.0)
        .center_y()
        .h(28.0)
        .grow(1.0)
        .min_w(0.0)
        .shrink()
        .focus_inset(p)
        .pl(6.0)
        .on_press(move |s: &mut App, tx: &mut Tx| toggle(s, &key, tx))
        .child(text(label).font(ROW).color(p.faint).shrink().min_w(0.0))
        .child(
            icon(
                if open {
                    &rune_kit::glyphs::TRIANGLE_DOWN
                } else {
                    &rune_kit::glyphs::TRIANGLE_RIGHT
                },
                10.0,
            )
            .color(p.icon_muted),
        )
}

fn server_name(s: &App, server: &ServerKey) -> String {
    if server.is_sidecar() {
        t!("rune.projectTabs.local").to_owned()
    } else {
        crate::servers::registry::label_of(s, server)
    }
}

pub(super) fn heading(s: &App, p: &Pal, key: &str, single: bool) -> El {
    let server = ServerKey::new(key);
    let label = if single {
        t!("home.projects").to_owned()
    } else {
        format!("{} - {}", t!("home.projects"), server_name(s, &server))
    };
    let anchor = format!("classic-add-{key}");
    let add = row()
        .key(anchor.clone())
        .role("button")
        .label_static(t!("home.project.add"))
        .help(t!("home.project.add"))
        .size(22.0, 22.0)
        .center()
        .radius(4.0)
        .focus_inset(p)
        .hover(p.hover)
        .press(p.pressed)
        .menu_button(anchor.clone(), move |s: &mut App, tx: &mut Tx| {
            open_projects(s, server.clone(), single, anchor.clone(), tx)
        })
        .child(icon(&ic::PLUS, 16.0).color(p.icon_muted));
    row()
        .key(format!("classic-heading-{key}"))
        .w_full()
        .h(28.0)
        .pr(2.0)
        .center_y()
        .hover_group_focus()
        .child(disclosure(
            s,
            p,
            format!("{}{key}", SERVER),
            label,
        ))
        .child(session_view::style::hover_reveal(add))
}

fn open_projects(s: &mut App, server: ServerKey, single: bool, anchor: String, tx: &mut Tx) {
    let servers = if single {
        crate::servers::registry::visible(s).into_iter().map(|e| e.key()).collect()
    } else {
        vec![server.clone()]
    };
    let open = groups(s);
    let mut sections = Vec::new();
    for key in servers {
        let projects = crate::servers::runtime::with_server_no_snap(s, &key, |s| {
            s.used_projects().into_iter().filter(|pr| {
                !open.iter().any(|g| g.server == key && opencode_kit::path::same(&g.directory, &pr.directory))
            }).map(|pr| (pr.id.clone(), pr.directory.clone(), crate::view::project_or_dir(Some(pr), &pr.directory))).collect::<Vec<_>>()
        });
        if let Some(projects) = projects.filter(|list| !list.is_empty()) {
            sections.push((key, projects));
        }
    }
    let mut menu = Menu::new(t!("home.project.add")).width(243.0).align(Align::End).gap(6.0).item_inset(6.0);
    let mut dirs = Vec::new();
    let grouped = sections.len() > 1;
    for (key, projects) in sections {
        if grouped {
            menu = menu.group(server_name(s, &key));
        }
        for (id, dir, name) in projects {
            menu = menu.item(Item::new(dirs.len().to_string(), name).project(format!("{}\0{dir}", key.as_str())));
            dirs.push((key.clone(), id, dir));
        }
    }
    menu = menu.pinned_action(Item::new("folder", t!("rune.projectTabs.folder")).icon(&ic::FOLDER_ADD_LEFT), 224.0);
    popup::open_drawn(s, menu, rune::PopupAnchor::Key(anchor), tx, move |s: &mut App, picked, tx| {
        let Some(choice) = picked else { return };
        if choice == "folder" {
            reveal(s, &server, tx);
            let target = server.clone();
            crate::projects::remote_picker::pick_with(
                s,
                &server,
                t!("command.project.open").to_owned(),
                tx,
                move |host, dir, tx| {
                    host.open_draft_in(&target, &dir, tx);
                },
            );
            return;
        }
        if let Some((key, id, dir)) = choice.parse::<usize>().ok().and_then(|i| dirs.get(i)) {
            load_project(s, key, id, dir, tx);
        }
    });
}

fn reveal(s: &mut App, server: &ServerKey, tx: &mut Tx) {
    let key = format!("{SERVER}{}", server.as_str());
    if folded(s, &key) {
        toggle(s, &key, tx);
    }
}

fn load_project(s: &mut App, key: &ServerKey, id: &str, dir: &str, tx: &mut Tx) {
    let Some(client) = crate::servers::runtime::with_server(s, key, |s| {
        s.touch_project(id);
        match &*s.source {
            crate::Source::Live { server, .. } => Some(server.clone()),
            _ => None,
        }
    }) else { return };
    if let (Some(client), Some(handle)) = (client, s.app_handle()) {
        let target = (key.clone(), id.to_owned(), dir.to_owned());
        if opencode_kit::async_task::spawn_async_background("project-tabs", async move {
            let list = client.fetch_sessions("/api/session?parentID=null&archived=false&order=desc&limit=100").await.unwrap_or_default();
            handle.update(move |s, tx| add_sessions(s, &target.0, &target.1, &target.2, list, tx));
        }).is_ok() {
            return;
        }
    }
    add_sessions(s, key, id, dir, Vec::new(), tx);
}

fn add_sessions(s: &mut App, key: &ServerKey, id: &str, dir: &str, list: Vec<opencode_kit::model::SessionInfo>, tx: &mut Tx) {
    let empty = crate::servers::runtime::with_server(s, key, |s| {
        let matches = |s: &App, info: &opencode_kit::model::SessionInfo| {
            info.parent.is_none() && !info.is_archived() && (opencode_kit::path::same(&info.directory, dir)
                || s.project_for_session(info).is_some_and(|pr| pr.id == id && opencode_kit::path::same(&pr.directory, dir)))
        };
        // A parked server can prune its index. Merge missing roots without replacing the full Home page.
        for info in list {
            if matches(s, &info) && s.session_untracked(&info.id).is_none() {
                s.sessions.push(info);
            }
        }
        let mut sessions: Vec<_> = s.sessions.iter().filter(|info| matches(s, info)).collect();
        if sessions.is_empty() { return true; }
        sessions.sort_by_key(|info| std::cmp::Reverse(s.recent_page.active_ms(info)));
        let tabs: Vec<_> = sessions.into_iter()
            .filter(|info| !s.tabs.iter().any(|tab| &tab.server == key && tab.id == info.id.as_str()))
            .take(100)
            .map(|info| crate::tabs::Tab::session_on(info.id.to_string(), key.clone(), info.title.to_string(), info.directory.clone()))
            .collect();
        if !tabs.is_empty() {
            s.tabs.extend(tabs);
            s.save_tabs();
        }
        false
    });
    if let Some(empty) = empty {
        reveal(s, key, tx);
        if empty {
            crate::servers::runtime::switch(s, key);
            s.new_session_in(dir, tx);
        }
    }
}
