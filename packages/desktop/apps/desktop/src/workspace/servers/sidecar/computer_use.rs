//! Only the built-in local desktop controls can attach or answer a Computer Use request.
use std::sync::OnceLock;

pub(crate) fn enabled() -> bool {
    static ENABLED: OnceLock<bool> = OnceLock::new();
    *ENABLED.get_or_init(|| super::server_flags().1 && std::env::var_os("OPENCODE_CUA_RUNTIME").is_some_and(|v| !v.is_empty()))
}

pub(crate) fn key() -> Option<&'static str> {
    static KEY: OnceLock<String> = OnceLock::new();
    enabled().then(|| {
        KEY.get_or_init(opencode_plugin_runtime::js::random_id)
            .as_str()
    })
}
