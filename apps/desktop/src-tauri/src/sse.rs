use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SseChannelMessage {
    Open,
    Event {
        event: serde_json::Value,
    },
    Error {
        status: u16,
        code: String,
        message: String,
        retryable: bool,
    },
    Closed,
}

// A newline is one ASCII byte and cannot split a UTF-8 code point. Decode
// complete lines only, keeping any incomplete code point in the raw tail.
#[derive(Default)]
pub struct IncrementalSseParser {
    tail: Vec<u8>,
    started: bool,
    frame: Frame,
}

#[derive(Default)]
struct Frame {
    data: String,
    event_name: String,
    event_id: String,
    discard: bool,
}

impl IncrementalSseParser {
    pub fn push_bytes(&mut self, chunk: &[u8]) -> Vec<Value> {
        let mut events = vec![];
        for part in chunk.split_inclusive(|b| *b == b'\n') {
            if self.tail.len() + self.frame.data.len() + part.len() > 16 * 1024 * 1024 {
                self.frame.discard = true;
                self.frame.data.clear();
                self.tail.clear();
                // This oversized line cannot be the empty frame delimiter.
                self.tail.push(b'!');
            } else {
                self.tail.extend_from_slice(part);
            }
            if part.ends_with(b"\n") {
                self.tail.pop();
                if let Some(event) = self.consume_line(false) {
                    events.push(event);
                }
            }
        }
        events
    }

    pub fn finish(&mut self) -> Vec<Value> {
        // parser.ts consumes a final unterminated data line only. A partial
        // id/event line must not overwrite the completed frame's metadata.
        if !self.tail.is_empty() {
            self.consume_line(true);
        }
        std::mem::take(&mut self.frame)
            .dispatch()
            .into_iter()
            .collect()
    }

    fn consume_line(&mut self, eof: bool) -> Option<Value> {
        let mut raw = self.tail.as_slice();
        if !self.started {
            raw = raw.strip_prefix(b"\xef\xbb\xbf").unwrap_or(raw);
            self.started = true;
        }
        let line = String::from_utf8_lossy(raw.strip_suffix(b"\r").unwrap_or(raw));
        let frame = &mut self.frame;
        if !eof && line.is_empty() {
            self.tail.clear();
            return std::mem::take(frame).dispatch();
        }
        if !frame.discard {
            if let Some(data) = line.strip_prefix("data:") {
                if !frame.data.is_empty() {
                    frame.data.push('\n');
                }
                frame.data.push_str(data.strip_prefix(' ').unwrap_or(data));
            } else if !eof {
                if let Some(name) = line.strip_prefix("event:") {
                    frame.event_name = name.trim().into();
                } else if let Some(id) = line.strip_prefix("id:") {
                    frame.event_id = id.trim().into();
                }
            }
        }
        self.tail.clear();
        None
    }
}

// The SDK falls back to Number.parseInt(id, 10) || 0, accepting a signed
// decimal prefix even when an opaque suffix follows the sequence number.
fn sequence_from_id(id: &str) -> i64 {
    let unsigned = id.strip_prefix(['+', '-']).unwrap_or(id);
    let digits = unsigned.bytes().take_while(u8::is_ascii_digit).count();
    id[..id.len() - unsigned.len() + digits]
        .parse()
        .unwrap_or_default()
}

impl Frame {
    fn dispatch(self) -> Option<Value> {
        if self.discard || self.data.is_empty() {
            return None;
        }
        let mut doc: Value = serde_json::from_str(&self.data).ok()?;
        if !doc.is_object() && !doc.is_array() {
            return None;
        }
        let seq = if doc["sequence_no"].is_number() {
            doc["sequence_no"].take()
        } else {
            json!(sequence_from_id(&self.event_id))
        };
        let payload = if doc["payload"].is_object() || doc["payload"].is_array() {
            doc["payload"].take()
        } else {
            json!({})
        };
        let kind = doc["event_type"]
            .as_str()
            .unwrap_or(if self.event_name.is_empty() {
                "message"
            } else {
                &self.event_name
            });
        Some(json!({
            "schema_version": "zen.workbench.events/v1",
            "sequence_no": seq,
            "event_type": kind,
            "session_id": doc["session_id"].as_str().unwrap_or_default(),
            "recorded_at": doc["recorded_at"].as_str().unwrap_or_default(),
            "payload": payload
        }))
    }
}

struct Entry {
    instance: String,
    token: Arc<CancellationToken>,
}
#[derive(Default)]
struct Registry {
    active: HashMap<String, Entry>,
    early_cancelled: HashMap<String, Instant>,
}
#[derive(Default)]
pub struct SseRegistry(Mutex<Registry>);
impl SseRegistry {
    pub fn register(&self, id: &str, instance: &str) -> Arc<CancellationToken> {
        let mut r = self.0.lock().unwrap();
        let token = Arc::new(CancellationToken::new());
        if r.early_cancelled
            .remove(id)
            .is_some_and(|t| t.elapsed() < Duration::from_secs(30))
            || r.active.contains_key(id)
        {
            token.cancel();
        } else {
            r.active.insert(
                id.into(),
                Entry {
                    instance: instance.into(),
                    token: token.clone(),
                },
            );
        }
        token
    }
    pub fn finish(&self, id: &str, token: &Arc<CancellationToken>) {
        let mut r = self.0.lock().unwrap();
        if r.active
            .get(id)
            .is_some_and(|entry| Arc::ptr_eq(&entry.token, token))
        {
            r.active.remove(id);
        }
    }
    pub fn count(&self, instance: &str) -> usize {
        self.0
            .lock()
            .unwrap()
            .active
            .values()
            .filter(|e| e.instance == instance)
            .count()
    }
    pub fn cancel(&self, id: &str) {
        let mut r = self.0.lock().unwrap();
        if let Some(e) = r.active.remove(id) {
            e.token.cancel();
            return;
        }
        let early = &mut r.early_cancelled;
        early.retain(|_, t| t.elapsed() < Duration::from_secs(30));
        if early.len() >= 1024 {
            if let Some(old) = early
                .iter()
                .min_by_key(|(_, time)| **time)
                .map(|(k, _)| k.clone())
            {
                early.remove(&old);
            }
        }
        early.insert(id.into(), Instant::now());
    }
    pub fn cancel_for_instance(&self, instance: &str) {
        self.0.lock().unwrap().active.retain(|_, e| {
            if e.instance != instance {
                return true;
            }
            e.token.cancel();
            false
        });
    }
    pub fn cancel_all(&self) {
        let mut r = self.0.lock().unwrap();
        for (_, e) in r.active.drain() {
            e.token.cancel();
        }
        r.early_cancelled.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sdk_bom_id_and_unterminated_lines() {
        // Capture parser.ts behavior for single-byte TextDecoder chunks.
        let input = concat!(
            "\u{feff}data: {\"session_id\":\"first\"}\n\n",
            "id: +42-tail\r\ndata: {}\n\n",
            "id: 7\ndata: {}\nid: ignored",
        );
        let mut parser = IncrementalSseParser::default();
        let mut events: Vec<_> = input
            .as_bytes()
            .chunks(1)
            .flat_map(|chunk| parser.push_bytes(chunk))
            .collect();
        events.extend(parser.finish());
        assert_eq!(events.len(), 3);
        assert_eq!(events[0]["session_id"], "first");
        assert_eq!(events[1]["sequence_no"], 42);
        assert_eq!(events[2]["sequence_no"], 7);

        let mut parser = IncrementalSseParser::default();
        let mut events =
            parser.push_bytes(b"data: []\n\ndata: null\n\ndata: 5\n\ndata: {}\nevent: partial");
        events.extend(parser.finish());
        assert_eq!(events.len(), 2);
        assert_eq!(events[1]["event_type"], "message");
    }

    #[test]
    fn byte_boundaries() {
        let input = concat!(
            ":ping\r\n\r\nid: 19\r\nevent: msg\r\n",
            "data: {\"payload\":\r\ndata:  {\"text\":\"你好世界\"}}\r\n\r\n",
            "data: garbage\n\nevent: WatchCursorOutOfRange\ndata: {}\n\n",
            "data: {\"sequence_no\":22}"
        );
        for size in [1, 5, 9, 512] {
            let mut parser = IncrementalSseParser::default();
            let mut events: Vec<_> = input
                .as_bytes()
                .chunks(size)
                .flat_map(|chunk| parser.push_bytes(chunk))
                .collect();
            events.extend(parser.finish());
            assert_eq!(events.len(), 3);
            assert_eq!(events[0]["payload"]["text"], "你好世界");
            assert_eq!(events[0]["sequence_no"], 19);
            assert_eq!(events[0]["event_type"], "msg");
            assert_eq!(
                events[1],
                json!({
                    "schema_version": "zen.workbench.events/v1",
                    "event_type": "WatchCursorOutOfRange",
                    "sequence_no": 0,
                    "session_id": "",
                    "recorded_at": "",
                    "payload": {}
                })
            );
            assert_eq!(events[2]["sequence_no"], 22);
            assert!(parser.finish().is_empty());
        }
    }
    #[test]
    fn whitespace_and_wire() {
        let mut p = IncrementalSseParser::default();
        assert!(p.push_bytes(b":keepalive\n\ndata:  indented\n").is_empty());
        assert_eq!(p.frame.data, " indented");
        assert_eq!(
            serde_json::to_value(SseChannelMessage::Open).unwrap(),
            json!({"kind":"open"})
        );
        assert_eq!(
            serde_json::to_value(SseChannelMessage::Event { event: json!({}) }).unwrap(),
            json!({"kind":"event","event":{}})
        );
    }
    #[test]
    fn cancellation() {
        let s = SseRegistry::default();
        let a = s.register("a", "one");
        let b = s.register("b", "one");
        let c = s.register("c", "two");
        assert_eq!(s.count("one"), 2);
        s.cancel("a");
        assert!(a.is_cancelled());
        assert_eq!(s.count("one"), 1);
        s.cancel_for_instance("one");
        assert!(b.is_cancelled());
        assert!(!c.is_cancelled());
        s.cancel_all();
        assert!(c.is_cancelled());
        assert_eq!(s.count("two"), 0);
        s.cancel("early");
        assert!(s.register("early", "one").is_cancelled());
        assert_eq!(s.count("one"), 0);
        assert!(!s.register("early", "one").is_cancelled());
    }
    #[test]
    fn stale_finish_cannot_remove_reused_id() {
        let s = SseRegistry::default();
        let a = s.register("a", "one");
        s.cancel("a");
        let b = s.register("a", "one");
        s.finish("a", &a);
        assert_eq!(s.count("one"), 1);
        s.finish("a", &b);
        assert_eq!(s.count("one"), 0);
    }
}
