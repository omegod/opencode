//! Provider removal run off the UI thread (`SettingsRequest::DisconnectProvider`). A provider
//! defined by configuration is removed from the config document; every other provider loses its
//! saved credentials, as Desktop's Disconnect does.

use opencode_i18n::t;
use opencode_kit::client::Server;
use serde_json::json;

use crate::jobs::format_wire_error;
use crate::pages::providers::ProviderTarget;

pub(crate) async fn disconnect(srv: &Server, id: &str, name: &str, target: ProviderTarget) -> Result<(), String> {
    match target {
        ProviderTarget::Configuration => remove_config(srv, id).await,
        ProviderTarget::Credentials => remove_credentials(srv, id, name).await,
    }
}

// PATCH only edits the highest-priority global file. Avoid partial deletion across sources,
// and verify the result because a missing key is a successful no-op on the server.
async fn remove_config(srv: &Server, id: &str) -> Result<(), String> {
    if definitions(srv, id).await? != 1 {
        return Err(t!("rune.provider.removeSource").into());
    }
    srv.write("PATCH", "/api/experimental/config", Some(json!({ "provider": { (id): null } })))
        .await
        .map_err(|e| format_wire_error(&e))?;
    if definitions(srv, id).await? != 0 {
        return Err(t!("rune.provider.removeSource").into());
    }
    Ok(())
}

async fn definitions(srv: &Server, id: &str) -> Result<usize, String> {
    let config = srv.get("/api/config").await.map_err(|e| format_wire_error(&e))?;
    let entries = config.get("data").unwrap_or(&config).as_array()
        .ok_or_else(|| t!("rune.provider.removeSource").to_owned())?;
    Ok(entries.iter().filter(|doc| doc["type"] == "document" && doc["info"]["providers"].get(id).is_some()).count())
}

async fn remove_credentials(srv: &Server, id: &str, name: &str) -> Result<(), String> {
    let integration = srv.integration(id, None).await?;
    if !integration.connections.iter().any(|c| c.credential) {
        return Err(t!("provider.disconnect.toast.noCredentials.description", provider = name));
    }
    for connection in &integration.connections {
        if connection.credential {
            srv.credential_remove(&connection.id).await?;
        }
    }
    Ok(())
}
