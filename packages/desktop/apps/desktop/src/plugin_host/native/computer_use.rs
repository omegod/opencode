//! Window-local App Cast receiver. The bundled plugin arranges surfaces, but
//! only this host can select their Mach destination or import their pixels.
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use browser_pane::{TabSurface, mach_pipe::MachReceiver};
use opencode_kernel::Slot;
use rune::{El, Tracked, el};
use serde_json::Value;

use crate::App;

pub(crate) static PREVIEWS: Slot<RefCell<State>> = Slot::new();

#[derive(Default)]
pub(crate) enum State {
    #[default]
    Idle,
    Showing(Box<Displays>),
}

pub(crate) struct Displays {
    connection: String,
    vm: Option<u64>,
    receiver: MachReceiver,
    surfaces: Arc<Mutex<HashMap<u64, TabSurface>>>,
}

enum Event<'a> {
    Connect,
    Disconnect(&'a str),
    Reap(Option<u64>),
    Mount(Box<Displays>),
}

fn step(state: &mut State, event: Event<'_>) -> State {
    let next = match event {
        Event::Mount(displays) => State::Showing(displays),
        Event::Disconnect(id) if !matches!(state, State::Showing(d) if d.connection == id) => return State::Idle,
        Event::Reap(Some(vm)) if matches!(state, State::Showing(d) if d.vm == Some(vm)) => return State::Idle,
        _ => State::Idle,
    };
    std::mem::replace(state, next)
}

fn retire(previous: State) {
    if let State::Showing(displays) = previous {
        // MachReceiver joins its worker after a receive timeout. Don't wait on the UI thread.
        let _ = std::thread::Builder::new().name("rune-cua-close".into()).spawn(move || drop(displays));
    }
}

pub(crate) fn reap(app: &App, plugin: &str, keep_vm: Option<u64>) {
    if plugin == "computer-use" && let Some(slot) = app.kernel.slots.try_untracked(&PREVIEWS) {
        retire(step(&mut slot.borrow_mut(), Event::Reap(keep_vm)));
    }
}

pub(crate) fn prepare(app: &App, method: &str, input: &mut Value) -> Result<(), String> {
    let Some(connection) = input["connectionID"].as_str() else { return Ok(()) };
    let mut state = app.kernel.slots.untracked(&PREVIEWS).borrow_mut();
    match method {
        "connect" => retire(step(&mut state, Event::Connect)),
        "disconnect" => retire(step(&mut state, Event::Disconnect(connection))),
        "preview" if input["kind"] == "mount" => {
            let views = input["views"].as_array().ok_or("Missing preview list")?;
            let ids: Vec<_> = views.iter().take(3).filter_map(|v| v["rx"].as_str()?.parse::<u64>().ok()).collect();
            if ids.len() != views.len() { return Err("Invalid preview list".into()); }
            let service = if ids.is_empty() {
                retire(step(&mut state, Event::Disconnect(connection)));
                String::new()
            } else {
                if !matches!(&*state, State::Showing(d) if d.connection == connection) {
                    let surfaces = Arc::default();
                    let tag = getrandom::u64().map_err(|e| e.to_string())?;
                    let receiver = MachReceiver::start(Arc::clone(&surfaces), tag)?;
                    let vm = Tracked::untracked(&app.plugins).half("computer-use").and_then(|h| h.adopted_vm.get());
                    let displays = Box::new(Displays { connection: connection.into(), vm, receiver, surfaces });
                    retire(step(&mut state, Event::Mount(displays)));
                }
                let State::Showing(d) = &*state else { unreachable!() };
                let mut surfaces = d.surfaces.lock().unwrap_or_else(PoisonError::into_inner);
                surfaces.retain(|id, _| ids.contains(id));
                for id in ids {
                    surfaces.entry(id).or_insert_with(|| {
                        let surface = TabSurface::new();
                        if let Some(wake) = Tracked::untracked(&app.waker) { surface.set_waker(wake.clone()); }
                        surface
                    });
                }
                d.receiver.service_name.clone()
            };
            input["service"] = service.into();
            input["scale"] = opencode_ui::scroller::device_scale().into();
        }
        _ => {}
    }
    Ok(())
}

pub(crate) fn draw(app: &App, plugin: &str, rx: &str) -> Option<El> {
    if plugin != "computer-use" || !Tracked::untracked(&app.plugins).is_builtin_plugin(plugin) { return None; }
    let state = app.kernel.slots.untracked(&PREVIEWS).borrow();
    let State::Showing(d) = &*state else { return None };
    let surface = d.surfaces.lock().unwrap_or_else(PoisonError::into_inner).get(&rx.parse::<u64>().ok()?).cloned()?;
    Some(surface.draw(el().role("img")))
}
