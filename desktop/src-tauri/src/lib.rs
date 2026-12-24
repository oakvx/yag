mod discovery;
mod relay;
mod updates;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, time::Duration};
use tauri::{ipc::Channel, State};
use reqwest::redirect::Policy;
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;
use url::Url;

/// Bytes of text in one message, attached files included, and of one picture.
/// The Host has its own limit for the whole request.
const TEXT_LIMIT: usize = 3 * 1024 * 1024;
const PICTURE_LIMIT: usize = 4 * 1024 * 1024;

#[derive(Default)]
struct AppState {
    active: Mutex<HashMap<String, CancellationToken>>,
    relay: Mutex<Option<relay::RelayHandle>>,
}

#[derive(Serialize, Deserialize)]
struct Model {
    id: String,
    #[serde(default)]
    yag_dedicated: bool,
    #[serde(default)]
    yag_remote_https: bool,
    #[serde(default)]
    yag_loopback_only: bool,
}

#[derive(Deserialize)]
struct ModelList {
    data: Vec<Model>,
}

#[derive(Serialize, Deserialize)]
struct ChatMessage {
    role: String,
    content: Content,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum Content {
    Text(String),
    Parts(Vec<Part>),
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Part {
    Text { text: String },
    ImageUrl { image_url: ImageUrl },
}

#[derive(Serialize, Deserialize)]
struct ImageUrl {
    url: String,
}

impl Content {
    fn valid(&self) -> bool {
        match self {
            Content::Text(text) => !text.is_empty() && text.len() <= TEXT_LIMIT,
            Content::Parts(parts) => !parts.is_empty() && parts.len() <= 11 && parts.iter().all(|part| match part {
                Part::Text { text } => !text.is_empty() && text.len() <= TEXT_LIMIT,
                // Only the picture itself: an address would make a server fetch it.
                Part::ImageUrl { image_url: ImageUrl { url } } =>
                    url.starts_with("data:image/jpeg;base64,") && url.len() <= PICTURE_LIMIT,
            }),
        }
    }
}

#[derive(Serialize)]
struct ChatEvent {
    kind: &'static str,
    text: Option<String>,
    prompt_tokens: Option<u64>,
    completion_tokens: Option<u64>,
}

impl ChatEvent {
    fn delta(text: String) -> Self {
        Self { kind: "delta", text: Some(text), prompt_tokens: None, completion_tokens: None }
    }
    fn thinking(text: String) -> Self {
        Self { kind: "thinking", text: Some(text), prompt_tokens: None, completion_tokens: None }
    }
    fn usage(prompt: u64, completion: u64) -> Self {
        Self {
            kind: "usage", text: None,
            prompt_tokens: Some(prompt), completion_tokens: Some(completion),
        }
    }
    fn done() -> Self {
        Self { kind: "done", text: None, prompt_tokens: None, completion_tokens: None }
    }
}

fn endpoint(raw: &str) -> Result<String, String> {
    let parsed = Url::parse(raw.trim()).map_err(|_| "Invalid server URL".to_string())?;
    let is_loopback = matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if parsed.scheme() != "https" && !(parsed.scheme() == "http" && is_loopback) {
        return Err("Use HTTPS for remote servers. HTTP is allowed only on localhost.".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some()
        || parsed.query().is_some() || parsed.fragment().is_some()
        || parsed.path() != "/" || parsed.host_str().is_none()
    {
        return Err("Enter only the server origin (for example https://192.168.1.50)".into());
    }
    Ok(parsed.as_str().trim_end_matches('/').to_string())
}

fn key_valid(key: &str) -> Result<(), String> {
    if key.len() < 16 || key.len() > 512 || key.contains('\r') || key.contains('\n') {
        return Err("Enter a valid YAG client API key (at least 16 characters).".into());
    }
    Ok(())
}

fn client() -> Result<reqwest::Client, String> {
    // Native OS root stores are respected; TLS certificate checks are never disabled.
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .redirect(Policy::none()) // Never forward a bearer token across redirects.
        .build()
        .map_err(|_| "Could not initialize the secure HTTP client".to_string())
}

async fn response_error(response: reqwest::Response) -> String {
    let status = response.status();
    // Avoid reflecting arbitrary, potentially sensitive upstream error bodies.
    let detail = match status.as_u16() {
        401 => "Invalid API key",
        403 => "Client key lacks the required scope",
        404 => "API endpoint not found",
        429 => "Request rate limit reached",
        502 | 503 | 504 => "Inference backend unavailable or saturated",
        _ => "Request failed",
    };
    format!("HTTP {}: {}", status.as_u16(), detail)
}

/// Removing a saved value leaves its text in the free space of the web view's
/// database. This removes the stored files, and the page then writes back what stays.
#[tauri::command]
fn erase_storage(window: tauri::WebviewWindow) -> Result<(), String> {
    window.clear_all_browsing_data().map_err(|_| "Cannot erase the stored files".to_string())
}

#[tauri::command]
async fn list_models(url: String, api_key: String) -> Result<Vec<Model>, String> {
    let origin = endpoint(&url)?;
    key_valid(&api_key)?;
    let response = client()?
        .get(format!("{origin}/v1/models"))
        .bearer_auth(&api_key)
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|_| "Cannot reach YAG. Check server address, network and trusted TLS CA.".to_string())?;
    if !response.status().is_success() {
        return Err(response_error(response).await);
    }
    let mut models = response.json::<ModelList>().await
        .map_err(|_| "Server returned an invalid model inventory".to_string())?.data;
    models.retain(|model| !model.id.is_empty() && model.id.len() <= 255);
    models.sort_by(|a, b| a.id.cmp(&b.id));
    models.dedup_by(|a, b| a.id == b.id);
    Ok(models)
}

#[derive(Serialize)]
struct ChatPayload<'a> {
    model: &'a str,
    messages: &'a [ChatMessage],
    stream: bool,
    temperature: f32,
    max_tokens: u32,
    stream_options: StreamOptions,
}

#[derive(Serialize)]
struct StreamOptions {
    include_usage: bool,
}

#[derive(Debug, PartialEq)]
enum Chunk {
    Delta(String),
    Thinking(String),
    Usage(u64, u64),
    Done,
    Ignore,
}

fn parse_payload(data: &str) -> Result<Vec<Chunk>, String> {
    if data.trim() == "[DONE]" {
        return Ok(vec![Chunk::Done]);
    }
    let value: serde_json::Value = serde_json::from_str(data)
        .map_err(|_| "Malformed streaming response from server".to_string())?;
    if value.get("error").is_some() {
        return Err("Upstream model returned an inference error".into());
    }
    let mut chunks = Vec::new();
    if let Some(content) = value.pointer("/choices/0/delta/content").and_then(|v| v.as_str()) {
        if !content.is_empty() {
            chunks.push(Chunk::Delta(content.to_string()));
        }
    }
    // Local servers name the field differently.
    if let Some(text) = ["reasoning", "reasoning_content"].iter().find_map(|name| {
        value.pointer(&format!("/choices/0/delta/{name}"))
            .and_then(|v| v.as_str()).filter(|text| !text.is_empty())
    }) {
        chunks.insert(0, Chunk::Thinking(text.to_string()));
    }
    if let Some(usage) = value.get("usage") {
        if let (Some(prompt), Some(completion)) = (
            usage.get("prompt_tokens").and_then(|v| v.as_u64()),
            usage.get("completion_tokens").and_then(|v| v.as_u64()),
        ) {
            chunks.push(Chunk::Usage(prompt, completion));
        }
    }
    if chunks.is_empty() {
        chunks.push(Chunk::Ignore);
    }
    Ok(chunks)
}

fn dispatch_sse(data: &mut String, on_event: &Channel<ChatEvent>) -> Result<bool, String> {
    if data.is_empty() {
        return Ok(false);
    }
    let payload = data.trim_end_matches('\n');
    let events = parse_payload(payload)?;
    data.clear();
    for event in events {
        let result = match event {
            Chunk::Delta(text) => on_event.send(ChatEvent::delta(text)),
            Chunk::Thinking(text) => on_event.send(ChatEvent::thinking(text)),
            Chunk::Usage(prompt, completion) => on_event.send(ChatEvent::usage(prompt, completion)),
            Chunk::Done => return Ok(true),
            Chunk::Ignore => continue,
        };
        if result.is_err() {
            return Err("Desktop window disconnected".into());
        }
    }
    Ok(false)
}

async fn run_chat(
    url: &str,
    api_key: &str,
    model: &str,
    messages: &[ChatMessage],
    cancel: &CancellationToken,
    on_event: &Channel<ChatEvent>,
    temperature: f32,
    max_tokens: u32,
) -> Result<(), String> {
    let origin = endpoint(url)?;
    key_valid(api_key)?;
    if model.is_empty() || model.len() > 255 {
        return Err("Select a valid model".into());
    }
    if messages.is_empty() || messages.len() > 80
        || messages.iter().any(|m| {
            !matches!(m.role.as_str(), "system" | "user" | "assistant")
                || !m.content.valid()
        })
    {
        return Err("Conversation exceeds the supported message limits".into());
    }
    if !temperature.is_finite() || !(0.0..=2.0).contains(&temperature)
        || !(64..=8192).contains(&max_tokens) {
        return Err("Invalid inference settings".into());
    }
    let payload = ChatPayload {
        model, messages, stream: true, temperature, max_tokens,
        stream_options: StreamOptions { include_usage: true },
    };
    let response = client()?
        .post(format!("{origin}/v1/chat/completions"))
        .bearer_auth(api_key)
        .json(&payload)
        .timeout(Duration::from_secs(3600))
        .send()
        .await
        .map_err(|_| "Cannot start inference. Check the server, model and TLS trust.".to_string())?;
    if !response.status().is_success() {
        return Err(response_error(response).await);
    }

    let mut stream = response.bytes_stream();
    let mut pending = Vec::<u8>::new();
    let mut data = String::new();
    let mut finished = false;
    loop {
        let next = tokio::select! {
            _ = cancel.cancelled() => return Err("Generation stopped".into()),
            next = stream.next() => next,
        };
        let Some(next) = next else { break };
        let bytes = next.map_err(|_| "Streaming connection interrupted".to_string())?;
        pending.extend_from_slice(&bytes);
        if pending.len() > 262144 {
            return Err("Streaming event exceeded the size limit".into());
        }
        while let Some(index) = pending.iter().position(|&b| b == b'\n') {
            let mut line = pending.drain(..=index).collect::<Vec<u8>>();
            line.pop(); // trailing LF
            if line.last() == Some(&b'\r') { line.pop(); }
            let line = std::str::from_utf8(&line)
                .map_err(|_| "Invalid UTF-8 in model response".to_string())?;
            if line.is_empty() {
                if dispatch_sse(&mut data, on_event)? {
                    finished = true;
                    break;
                }
            } else if let Some(value) = line.strip_prefix("data:") {
                if data.len() + value.len() > 262144 {
                    return Err("Streaming data exceeded the size limit".into());
                }
                data.push_str(value.trim_start());
                data.push('\n');
            }
        }
        if finished { break; }
    }
    if !finished && !pending.is_empty() {
        let tail = std::str::from_utf8(&pending)
            .map_err(|_| "Incomplete UTF-8 in model response".to_string())?;
        if let Some(value) = tail.trim_end_matches('\r').strip_prefix("data:") {
            data.push_str(value.trim_start());
        }
    }
    if !finished {
        finished = dispatch_sse(&mut data, on_event)?;
    }
    if !finished {
        return Err("Stream ended without a completion marker".into());
    }
    let _ = on_event.send(ChatEvent::done());
    Ok(())
}

#[tauri::command]
async fn stream_chat(
    url: String,
    api_key: String,
    model: String,
    messages: Vec<ChatMessage>,
    request_id: String,
    on_event: Channel<ChatEvent>,
    temperature: f32,
    max_tokens: u32,
    state: State<'_, AppState>,
) -> Result<(), String> {
    if request_id.is_empty() || request_id.len() > 80 {
        return Err("Invalid request ID".into());
    }
    let cancel = CancellationToken::new();
    {
        let mut active = state.active.lock().await;
        if active.contains_key(&request_id) {
            return Err("Duplicate request ID".into());
        }
        active.insert(request_id.clone(), cancel.clone());
    }
    let result = tokio::select! {
        _ = cancel.cancelled() => Err("Generation stopped".into()),
        result = run_chat(&url, &api_key, &model, &messages, &cancel, &on_event, temperature, max_tokens) => result,
    };
    state.active.lock().await.remove(&request_id);
    result
}

#[tauri::command]
async fn cancel_chat(request_id: String, state: State<'_, AppState>) -> Result<(), String> {
    if let Some(token) = state.active.lock().await.get(&request_id) {
        token.cancel();
    }
    Ok(())
}


#[tauri::command]
async fn start_relay(url: String, api_key: String, allow_external: bool, state: State<'_, AppState>) -> Result<relay::RelayInfo, String> {
    let origin = endpoint(&url)?;
    key_valid(&api_key)?;
    // Snapshot the authenticated inventory. External/dedicated IDs are denied
    // unless the user explicitly opted into exposing them to localhost apps.
    let models = list_models(url, api_key.clone()).await?;
    let allowed = models.into_iter()
        .filter(|model| allow_external ||
            (model.yag_loopback_only && !model.yag_remote_https && !model.yag_dedicated))
        .map(|model| model.id)
        .collect::<Vec<_>>();
    if allowed.is_empty() {
        return Err("No relay-eligible models. Enable external provider access explicitly if intended.".into());
    }
    let mut active = state.relay.lock().await;
    if active.is_some() { return Err("A local relay is already running".into()); }
    let (info, handle) = relay::start(origin, api_key, allowed).await?;
    *active = Some(handle);
    Ok(info)
}

#[tauri::command]
async fn stop_relay(state: State<'_, AppState>) -> Result<(), String> {
    if let Some(handle) = state.relay.lock().await.take() {
        handle.cancel.cancel();
    }
    Ok(())
}

#[tauri::command]
async fn discover_hosts() -> Result<Vec<discovery::DiscoveredHost>, String> {
    discovery::scan().await
}


#[tauri::command]
async fn check_updates() -> Result<updates::VersionInfo, String> {
    // Explicit or opt-in check. No client key, prompts or model IDs are sent.
    updates::check().await
}

#[tauri::command]
async fn download_update(app: tauri::AppHandle, tag: String) -> Result<String, String> {
    // Never auto-execute downloaded installers; OS signing is not available yet.
    updates::download(app, tag).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![list_models, stream_chat, cancel_chat, start_relay, stop_relay, discover_hosts, check_updates, download_update, erase_storage])
        .run(tauri::generate_context!())
        .expect("failed to launch YAG Desktop");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_requires_tls_for_remote_hosts() {
        assert_eq!(endpoint("https://192.168.1.50").unwrap(), "https://192.168.1.50");
        assert_eq!(endpoint("http://localhost:8080").unwrap(), "http://localhost:8080");
        assert!(endpoint("http://192.168.1.50").is_err());
        assert!(endpoint("https://example.com/path").is_err());
        assert!(endpoint("https://user:password@example.com").is_err());
        assert!(endpoint("file:///etc/passwd").is_err());
        assert!(endpoint("https://example.com/?x=1").is_err());
    }

    #[test]
    fn model_inventory_defaults_to_local_without_unverified_egress_hints() {
        let legacy: ModelList = serde_json::from_str(
            r#"{"data":[{"id":"local-model"}]}"#
        ).unwrap();
        assert!(!legacy.data[0].yag_remote_https);
        assert!(!legacy.data[0].yag_dedicated);
        // Legacy/untrusted provider metadata must not grant cloud access.
        assert!(!legacy.data[0].yag_loopback_only);

        let dedicated: ModelList = serde_json::from_str(
            r#"{"data":[{"id":"cloud-model","yag_dedicated":true,"yag_remote_https":true}]}"#
        ).unwrap();
        assert!(dedicated.data[0].yag_remote_https);
        assert!(dedicated.data[0].yag_dedicated);
        assert!(!dedicated.data[0].yag_loopback_only);
        let local: ModelList = serde_json::from_str(
            r#"{"data":[{"id":"local","yag_loopback_only":true,"yag_remote_https":false}]}"#
        ).unwrap();
        assert!(local.data[0].yag_loopback_only);
    }

    #[test]
    fn parses_streaming_deltas_and_usage() {
        assert_eq!(parse_payload("[DONE]").unwrap(), vec![Chunk::Done]);
        assert_eq!(
            parse_payload(r#"{"choices":[{"delta":{"content":"Hello"}}]}"#).unwrap(),
            vec![Chunk::Delta("Hello".into())]
        );
        for field in ["reasoning", "reasoning_content"] {
            assert_eq!(
                parse_payload(&format!(r#"{{"choices":[{{"delta":{{"content":"","{field}":"Hmm"}}}}]}}"#)).unwrap(),
                vec![Chunk::Thinking("Hmm".into())]
            );
        }
        assert_eq!(
            parse_payload(r#"{"choices":[{"delta":{"content":null,"reasoning_content":""}}]}"#).unwrap(),
            vec![Chunk::Ignore]
        );
        assert_eq!(
            parse_payload(r#"{"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":9}}"#).unwrap(),
            vec![Chunk::Usage(3, 9)]
        );
        assert!(parse_payload("not json").is_err());
    }

    #[test]
    fn accepts_text_and_pictures_but_never_a_picture_address() {
        let content = |json: &str| serde_json::from_str::<Content>(json).unwrap();
        assert!(content(r#""Hello""#).valid());
        assert!(!content(r#""""#).valid());
        let picture = content(r#"[{"type":"text","text":"What is this?"},{"type":"image_url","image_url":{"url":"data:image/jpeg;base64,AAAA"}}]"#);
        assert!(picture.valid());
        assert_eq!(serde_json::to_value(&picture).unwrap()[1]["image_url"]["url"], "data:image/jpeg;base64,AAAA");
        for url in ["https://example.com/a.jpg", "file:///etc/passwd", "data:text/html,x"] {
            assert!(!content(&format!(r#"[{{"type":"image_url","image_url":{{"url":"{url}"}}}}]"#)).valid());
        }
        assert!(serde_json::from_str::<Content>(r#"[{"type":"other"}]"#).is_err());
    }
}
