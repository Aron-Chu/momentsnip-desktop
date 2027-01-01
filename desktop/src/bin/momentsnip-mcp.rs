//! Private stdio server. The sample pack is available only with --samples.
#[allow(dead_code)]
#[path = "../connector.rs"]
mod connector;
#[path = "../sample_pack.rs"]
mod sample_pack;
#[path = "../samples.rs"]
mod samples;
use sample_pack::Catalog;
use serde_json::{Value, json};
use std::io::{self, BufRead, Read, Write};

const MODERN: &str = "2026-07-28";
const LEGACY: &str = "2025-11-25";
const LIMIT: u64 = 65536;
#[derive(PartialEq)]
enum State {
    New,
    Initializing,
    Ready,
}

fn error(code: i32, message: &str) -> Value {
    json!({"code":code,"message":message})
}
fn invalid() -> Value {
    error(-32602, "Invalid parameters")
}
fn features(catalog: Option<&Catalog>) -> Value {
    if catalog.is_some() {
        json!({"tools":{},"resources":{}})
    } else {
        json!({"tools":{}})
    }
}

fn tools(catalog: Option<&Catalog>) -> Value {
    let mut list = json!({"tools":[
        {"name":"inspect_offered_clip","description":"Read only the dimensions, duration, expiration and offer ID of the clip explicitly shared in Momentsnip Desktop.",
        "inputSchema":{"type":"object","properties":{},"additionalProperties":false}},
        {"name":"open_in_tiltup","description":"Request Desktop review for this exact offer. The user must approve before Tiltup opens.",
        "inputSchema":{"type":"object","properties":{"offerId":{"type":"string","pattern":"^[0-9a-f]{32}$"}},"required":["offerId"],"additionalProperties":false}}
    ]});
    if catalog.is_some() {
        Catalog::add_tools(list["tools"].as_array_mut().expect("tool array"));
    }
    list
}

fn call(p: &Value, catalog: Option<&Catalog>) -> Result<Value, Value> {
    let empty = json!({});
    let args = p
        .get("arguments")
        .unwrap_or(&empty)
        .as_object()
        .ok_or_else(invalid)?;
    let output = match p["name"].as_str() {
        Some("inspect_offered_clip") if args.is_empty() => {
            connector::inspect().map(|v| v.to_string())
        }
        Some("open_in_tiltup") if args.len() == 1 => {
            let id = args
                .get("offerId")
                .and_then(Value::as_str)
                .filter(|s| {
                    s.len() == 32
                        && s.bytes()
                            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
                })
                .ok_or_else(invalid)?;
            connector::request(id).map(|_| "pending user review".into())
        }
        Some(name) if catalog.is_some() => return catalog.ok_or_else(invalid)?.call(name, args),
        _ => return Err(invalid()),
    };
    let failed = output.is_err();
    let text = output
        .unwrap_or_else(|_| "No matching offer available or a request is already pending.".into());
    Ok(json!({"content":[{"type":"text","text":text}],"isError":failed}))
}

fn dispatch(
    method: &str,
    p: &Value,
    state: &mut State,
    catalog: Option<&Catalog>,
) -> Result<Value, Value> {
    let info = json!({"name":"momentsnip-mcp","version":env!("CARGO_PKG_VERSION")});
    let meta = &p["_meta"];
    let version = meta.get("io.modelcontextprotocol/protocolVersion");
    let modern = version.is_some();
    if let Some(version) = version {
        if version != MODERN {
            return Err(
                json!({"code":-32022,"message":"Unsupported protocol version","data":{"supported":[MODERN,LEGACY],"requested":version}}),
            );
        }
        let client = &meta["io.modelcontextprotocol/clientInfo"];
        if !client["name"].is_string()
            || !client["version"].is_string()
            || !meta["io.modelcontextprotocol/clientCapabilities"].is_object()
        {
            return Err(invalid());
        }
    } else if method == "initialize" && *state == State::New {
        if !p["protocolVersion"].is_string()
            || !p["capabilities"].is_object()
            || !p["clientInfo"]["name"].is_string()
            || !p["clientInfo"]["version"].is_string()
        {
            return Err(invalid());
        }
        *state = State::Initializing;
        return Ok(
            json!({"protocolVersion":LEGACY,"capabilities":features(catalog),"serverInfo":info}),
        );
    } else if *state != State::Ready && method != "ping" {
        return Err(error(-32600, "Initialize first or supply MCP metadata"));
    }
    let mut result = match method {
        "server/discover" if modern => {
            json!({"supportedVersions":[MODERN,LEGACY],"capabilities":features(catalog)})
        }
        "ping" => json!({}),
        "tools/list" => tools(catalog),
        "tools/call" => call(p, catalog)?,
        "resources/list" | "resources/templates/list" | "resources/read" if catalog.is_some() => {
            let library = catalog.ok_or_else(invalid)?;
            match method {
                "resources/read" => library.read(p)?,
                "resources/templates/list" => json!({"resourceTemplates":[]}),
                _ => library.resources(),
            }
        }
        _ => return Err(error(-32601, "Method not found")),
    };
    if modern {
        result["resultType"] = json!("complete");
        result["_meta"] = json!({"io.modelcontextprotocol/serverInfo":info});
    }
    Ok(result)
}

fn reply(line: &[u8], state: &mut State, catalog: Option<&Catalog>) -> Option<Value> {
    let Ok(msg) = serde_json::from_slice::<Value>(line) else {
        return Some(json!({"jsonrpc":"2.0","id":null,"error":error(-32700,"Parse error")}));
    };
    let bad = || Some(json!({"jsonrpc":"2.0","id":null,"error":error(-32600,"Invalid request")}));
    if msg["jsonrpc"] != "2.0"
        || !msg["method"].is_string()
        || msg.get("result").is_some()
        || msg.get("error").is_some()
    {
        return bad();
    }
    let method = msg["method"].as_str()?;
    let empty = json!({});
    let params = msg.get("params").unwrap_or(&empty);
    let Some(id) = msg.get("id") else {
        if method == "notifications/initialized"
            && *state == State::Initializing
            && params.is_object()
        {
            *state = State::Ready
        }
        return None;
    };
    if !(id.is_i64() || id.is_u64() || id.is_string()) {
        return bad();
    }
    let result = if params.is_object() {
        dispatch(method, params, state, catalog)
    } else {
        Err(invalid())
    };
    Some(match result {
        Ok(v) => json!({"jsonrpc":"2.0","id":id,"result":v}),
        Err(e) => json!({"jsonrpc":"2.0","id":id,"error":e}),
    })
}

fn main() -> io::Result<()> {
    let mut args = std::env::args_os().skip(1);
    let catalog = match args.next() {
        None => None,
        Some(flag) if flag == "--samples" && args.next().is_none() => {
            Some(Catalog::load().map_err(|_| {
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    "Expected a complete, verified Samples/media folder beside the companion.",
                )
            })?)
        }
        _ => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Usage: momentsnip-mcp [--samples]",
            ));
        }
    };
    let mut input = io::stdin().lock();
    let mut out = io::stdout().lock();
    let mut state = State::New;
    let mut line = Vec::new();
    loop {
        line.clear();
        let n = input
            .by_ref()
            .take(LIMIT + 1)
            .read_until(b'\n', &mut line)?;
        if n == 0 || n as u64 > LIMIT || line.last() != Some(&b'\n') {
            return Ok(());
        }
        if let Some(response) = reply(&line, &mut state, catalog.as_ref()) {
            writeln!(out, "{response}")?;
            out.flush()?;
        }
    }
}
