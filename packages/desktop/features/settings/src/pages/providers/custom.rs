//! Edit/Remove menu for custom providers defined only by configuration.

#![forbid(unsafe_code)]

use opencode_i18n::t;
#[cfg(not(target_arch = "wasm32"))]
use opencode_ui::popup::PopupHost;
use opencode_ui::popup::{dots_menu_button_face, Item, Menu};
use opencode_ui::palette::Pal;
use rune::{Align, El, Tx};

#[cfg(not(target_arch = "wasm32"))]
use opencode_ui::popup::{self, MenuButton as _};
#[cfg(target_arch = "wasm32")]
use std::any::Any;
#[cfg(target_arch = "wasm32")]
use super::split_bridge;
use super::view::{ask_disconnect_provider, ProvidersOps};
use super::ProviderTarget;
use crate::host::{ProviderRow, SettingsHost};

pub(super) struct CustomMenuArgs {
    pub(super) anchor: String,
    pub(super) id: String,
    pub(super) name: String,
}

pub(super) fn custom_provider_menu(ops: &dyn ProvidersOps, p: &Pal, pi: &ProviderRow) -> El {
    let anchor = format!("settings-provider-custom-{}", pi.id);
    let open = ops.menu_open(&anchor);
    let label = t!("common.moreOptions").to_owned();
    let dots = dots_menu_button_face(p, &anchor, label, 32.0, open);
    ops.wire_custom_menu(dots, CustomMenuArgs { anchor, id: pi.id.clone(), name: pi.name.clone() })
}

fn build_popup_menu() -> Menu {
    Menu::new(t!("common.moreOptions")).align(Align::End).gap(6.0)
        .item(Item::new("edit", t!("common.edit")))
        .item(Item::new("remove", t!("rune.provider.remove")))
}

fn handle_pick(s: &mut dyn SettingsHost, picked: Option<&str>, id: &str, name: &str, tx: &mut Tx) {
    match picked {
        Some("edit") => s.open_connect(Some(&format!("fork:edit:{id}")), true, tx),
        Some("remove") => ask_disconnect_provider(s, id, name, ProviderTarget::Configuration, tx),
        _ => {}
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub(super) fn wire_native<H: SettingsHost + PopupHost + 'static>(dots: El, args: CustomMenuArgs) -> El {
    let CustomMenuArgs { anchor, id, name } = args;
    let anchor_click = anchor.clone();
    dots.menu_button(anchor, move |s: &mut H, tx: &mut Tx| {
        let menu = build_popup_menu();
        let (id, name) = (id.clone(), name.clone());
        popup::open(s, menu, anchor_click.clone(), tx, move |s: &mut H, picked, tx| {
            handle_pick(s, picked, &id, &name, tx);
        });
    })
}

#[cfg(target_arch = "wasm32")]
pub(super) fn wire_wasm(dots: El, args: CustomMenuArgs) -> El {
    let CustomMenuArgs { anchor, id, name } = args;
    let anchor_click = anchor.clone();
    split_bridge::wire_menu_button(dots, anchor, Box::new(move |s: &mut dyn Any, tx: &mut Tx| {
        let menu = build_popup_menu();
        let (id, name) = (id.clone(), name.clone());
        split_bridge::popup_open(s, menu, anchor_click.clone(), tx, Box::new(move |s: &mut dyn Any, picked: Option<&str>, tx: &mut Tx| {
            split_bridge::with_settings_host_mut(s, |h| handle_pick(h, picked, &id, &name, tx));
        }));
    }))
}
