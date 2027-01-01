//! Expose only the verified starter pack when the host explicitly opts in.
use crate::{
    error, invalid,
    sample_pack::{Catalog, Sample},
};
use base64::prelude::*;
use serde_json::{Value, json};
impl Sample {
    fn uri(&self) -> String {
        format!("momentsnip://samples/{}", self.file)
    }
    fn mime(&self) -> &'static str {
        if self.format() == "gif" {
            "image/gif"
        } else {
            "video/mp4"
        }
    }
    fn info(&self) -> Value {
        json!({"id":self.id, "title":self.title, "category":self.category, "file":self.file,
            "width":self.width, "height":self.height, "seconds":self.seconds, "shape":self.shape(),
            "format":self.format(), "credit":self.credit, "source":self.source, "uri":self.uri(),
            "gallery":format!("Samples/index.html#clip/{}",self.id)})
    }
    fn resource(&self) -> Value {
        json!({"name":self.file,"title":self.title, "uri":self.uri(), "mimeType":self.mime(),
            "description":format!("{} s · {} × {} · {} · {}",self.seconds,self.width,self.height,self.credit,self.source)})
    }
    fn matches(&self, query: &str) -> bool {
        let terms = format!(
            "{} {} {} {} {} {} {}",
            self.id,
            self.title,
            self.category,
            self.tags,
            self.credit,
            self.format(),
            self.shape()
        )
        .to_lowercase();
        query.split_whitespace().all(|word| terms.contains(word))
    }
}

impl Catalog {
    pub fn resources(&self) -> Value {
        json!({"resources":self.entries.iter().map(Sample::resource).collect::<Vec<_>>()})
    }

    pub fn read(&self, p: &Value) -> Result<Value, Value> {
        let uri = p["uri"].as_str().ok_or_else(invalid)?;
        let entry = self
            .entries
            .iter()
            .find(|s| s.uri() == uri)
            .ok_or_else(|| error(-32002, "Resource not found"))?;
        let bytes = self
            .bytes(entry, false)
            .map_err(|_| error(-32002, "Resource not found"))?;
        Ok(
            json!({"contents":[{"uri":entry.uri(),"mimeType":entry.mime(),"blob":BASE64_STANDARD.encode(bytes)}]}),
        )
    }

    pub fn add_tools(tools: &mut Vec<Value>) {
        tools.push(json!({"name":"search_starter_clips",
            "description":"Search the 12 bundled example videos and GIFs. All query words must match. No personal files. Use preview_starter_clip for a still or read the result URI for the original file.",
            "annotations":{"readOnlyHint":true,"openWorldHint":false},
            "inputSchema":{"type":"object","additionalProperties":false,"properties":{
                "query":{"type":"string","maxLength":96},"format":{"type":"string","enum":["mp4","gif"]},
                "shape":{"type":"string","enum":["portrait","landscape"]}}}}));
        tools.push(json!({"name":"preview_starter_clip",
            "description":"Get one starter still, attribution, local gallery reference and downloadable resource link. Only accepts a starter ID from search_starter_clips.",
            "annotations":{"readOnlyHint":true,"openWorldHint":false},
            "inputSchema":{"type":"object","additionalProperties":false,"properties":{"id":{"type":"string","maxLength":32}},"required":["id"]}}));
    }

    pub fn call(&self, name: &str, args: &serde_json::Map<String, Value>) -> Result<Value, Value> {
        match name {
            "search_starter_clips" => {
                for (k, v) in args {
                    let s = v.as_str().ok_or_else(invalid)?;
                    match k.as_str() {
                        "format" if matches!(s, "mp4" | "gif") => {}
                        "shape" if matches!(s, "portrait" | "landscape") => {}
                        "query" if s.chars().count() <= 96 && !s.chars().any(char::is_control) => {}
                        _ => return Err(invalid()),
                    }
                }
                let query = args
                    .get("query")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_lowercase();
                let found: Vec<_> = self
                    .entries
                    .iter()
                    .filter(|item| {
                        args.get("format").is_none_or(|v| v == item.format())
                            && args.get("shape").is_none_or(|v| v == item.shape())
                            && item.matches(&query)
                    })
                    .map(Sample::info)
                    .collect();
                Ok(json!({"content":[{"type":"text","text":Value::Array(found).to_string()}]}))
            }
            "preview_starter_clip" if args.len() == 1 => {
                let id = args.get("id").and_then(Value::as_str).ok_or_else(invalid)?;
                let entry = self
                    .entries
                    .iter()
                    .find(|s| s.id == id)
                    .ok_or_else(invalid)?;
                let Ok(still) = self.bytes(entry, true) else {
                    return Ok(
                        json!({"isError":true,"content":[{"type":"text","text":"Starter still unavailable. Check the sample pack."}]}),
                    );
                };
                let mut link = entry.resource();
                link["type"] = json!("resource_link");
                Ok(
                    json!({"content":[{"type":"text","text":entry.info().to_string()},
                    {"type":"image","mimeType":"image/webp","data":BASE64_STANDARD.encode(still)},link]}),
                )
            }
            _ => Err(invalid()),
        }
    }
}
