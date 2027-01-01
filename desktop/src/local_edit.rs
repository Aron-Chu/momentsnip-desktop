use reqwest::{Client, redirect::Policy};
use serde_json::{Value, json};
use std::time::Duration;
use tauri::WebviewWindow;

const MODEL: &str = "qwen3:4b";
const SYSTEM: &str =
    include_str!("../../frontend/src/features/quickEditor/promptInstructions.txt");
const UNAVAILABLE: &str = "Desktop AI is unavailable. Try edit commands instead.";

fn client(seconds: u64) -> Result<Client, &'static str> {
    Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(seconds))
        .build()
        .map_err(|_| UNAVAILABLE)
}

async fn read(mut response: reqwest::Response) -> Result<Value, &'static str> {
    if !response.status().is_success() {
        return Err(UNAVAILABLE);
    }
    let mut bytes = Vec::new();
    while let Some(part) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
        if bytes.len() + part.len() > 65536 {
            return Err(UNAVAILABLE);
        }
        bytes.extend_from_slice(&part);
    }
    serde_json::from_slice(&bytes).map_err(|_| UNAVAILABLE)
}

async fn installed() -> Result<bool, &'static str> {
    let reply = client(2)?
        .get("http://127.0.0.1:11434/api/tags")
        .send()
        .await
        .map_err(|_| UNAVAILABLE)?;
    Ok(read(reply).await?["models"]
        .as_array()
        .is_some_and(|models| {
            models
                .iter()
                .any(|m| m["name"] == MODEL && m.get("remote_host").is_none())
        }))
}

#[tauri::command]
pub async fn local_edit_available(window: WebviewWindow) -> bool {
    window.label() == "tiltup" && installed().await.unwrap_or(false)
}

#[tauri::command]
pub async fn local_edit_plan(window: WebviewWindow, text: String) -> Result<String, &'static str> {
    if window.label() != "tiltup" {
        return Err(UNAVAILABLE);
    }
    plan(&text).await
}

async fn plan(text: &str) -> Result<String, &'static str> {
    if text.trim().is_empty() || text.encode_utf16().count() > 400 || !installed().await? {
        return Err(UNAVAILABLE);
    }
    let reply = client(50)?.post("http://127.0.0.1:11434/api/generate").json(&json!({
        "model": MODEL, "system": SYSTEM, "prompt": text, "stream": false, "think": false,
        "keep_alive": "2m", "options": {"temperature": 0, "num_predict": 256},
        "format": {"type":"object", "properties":{"commands":{"type":"string"}}, "required":["commands"], "additionalProperties":false}
    })).send().await.map_err(|_| UNAVAILABLE)?;
    let data = read(reply).await?;
    if data["done_reason"] != "stop" {
        return Err(UNAVAILABLE);
    }
    let raw = data["response"]
        .as_str()
        .filter(|s| s.len() <= 4096)
        .ok_or(UNAVAILABLE)?;
    let value: Value = serde_json::from_str(raw).map_err(|_| UNAVAILABLE)?;
    let commands = value["commands"].as_str().ok_or(UNAVAILABLE)?;
    Ok(json!({"commands":commands}).to_string())
}

#[test]
#[ignore = "requires installed Ollama and Qwen3 4B"]
fn real_model() {
    tauri::async_runtime::block_on(async {
        let reply = plan("Give this a warmer color palette and a one by one aspect ratio")
            .await
            .unwrap();
        println!("{reply}");
        assert!(reply.contains("Warm look") && reply.contains("Square"));
    });
}
