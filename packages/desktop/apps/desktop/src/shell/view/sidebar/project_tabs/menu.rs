use super::*;
use crate::popup::{self, Item, Menu};
use crate::projects::ProjectsHost;
use rune::PopupAnchor;

pub(super) fn group_header(s: &mut App, id: &str, at: PopupAnchor, tx: &mut Tx) {
    let list = groups(s);
    let Some(section) = list.iter().find(|g| g.id == id) else {
        return;
    };
    let open = section.members.clone();
    let Some(tab) = open.first().and_then(|u| s.tab(u)) else {
        return;
    };
    let server = tab.server.clone();
    let (dir, mut project) = {
        let face = crate::view::tab_strip::face(s, tab);
        (
            face.project.map_or_else(|| face.dir.to_owned(), |pr| pr.directory.clone()),
            face.project.cloned(),
        )
    };
    // A draft tab carries no project (`tab_face`), and a parked server's tabs may not either;
    // resolve the group's directory against its own server so "Edit project" still works.
    if project.is_none() {
        project = crate::servers::runtime::with_server(s, &server, |s| s.project_at(&dir).cloned()).flatten();
    }
    let groups: Vec<_> = list.iter().filter(|g| g.server == server).map(|g| g.id.clone()).collect();
    let Some(pos) = groups.iter().position(|g| g == id) else {
        return;
    };
    let compact = matches!(at, PopupAnchor::Key(_));
    let mut menu = Menu::new(section.name.clone()).min_width(192.0);
    if !compact {
        menu = menu.item(Item::new("new", t!("rune.projectTabs.new")));
    }
    menu = menu
        .item(Item::new("edit", t!("dialog.project.edit.title")).enabled(project.is_some()))
        .item(Item::new("sessions", t!("rune.projectTabs.sessions")));
    if !compact {
        menu = menu
            .separator()
            .item(Item::new("up", t!("rune.projectTabs.moveUp")).enabled(pos > 0))
            .item(Item::new("down", t!("rune.projectTabs.moveDown")).enabled(pos + 1 < groups.len()));
    }
    let menu = menu
        .separator()
        .item(Item::new("close", t!("common.close")).enabled(!open.is_empty()));
    tx.instant();
    popup::open(s, menu, at, tx, move |s: &mut App, picked, tx| {
        tx.instant();
        match picked {
            Some("new") => s.open_draft_in(&server, &dir, tx),
            Some("edit") => {
                let Some(pr) = &project else { return };
                s.switch_server(&server);
                s.open_project_settings(&server, &pr.id, tx);
            }
            Some("sessions") => {
                if let Some(pr) = &project {
                    crate::view::home::browse::history(s, &server, pr, tx);
                } else {
                    s.switch_server(&server);
                    s.go_home(tx);
                }
            }
            Some(step @ ("up" | "down")) => {
                let to = if step == "up" {
                    pos.checked_sub(1)
                } else {
                    Some(pos + 1).filter(|i| *i < groups.len())
                };
                let Some(to) = to else { return };
                reorder(s, &groups[pos], &groups[to]);
                tx.animated();
            }
            Some("close") => s.close_tabs_bulk(&open, tx),
            _ => {}
        }
    });
}
