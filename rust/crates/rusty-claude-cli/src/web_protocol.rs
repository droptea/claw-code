//! Browser transport for the existing LiveCli. No model/tool loop lives here.
use runtime::{
    ConversationEvent, PermissionPromptDecision, PermissionRequest, TurnInterruptSignal,
};
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};

static SIGNAL: OnceLock<Mutex<Option<TurnInterruptSignal>>> = OnceLock::new();
static APPROVALS: OnceLock<Mutex<mpsc::Receiver<Value>>> = OnceLock::new();
static NEXT_APPROVAL: AtomicU64 = AtomicU64::new(1);

pub fn enabled() -> bool {
    std::env::var("CLAW_WEB_PROTOCOL").as_deref() == Ok("1")
}
pub fn emit(value: Value) {
    if !enabled() {
        return;
    }
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "{}", value);
    let _ = out.flush();
}
pub fn set_signal(signal: TurnInterruptSignal) {
    if enabled() {
        *SIGNAL.get_or_init(|| Mutex::new(None)).lock().unwrap() = Some(signal);
    }
}
pub fn event(event: ConversationEvent) {
    let frame = match event {
        ConversationEvent::AgentBegin { session_id } => {
            json!({"type":"native_turn_start","session_id":session_id})
        }
        ConversationEvent::ToolUse {
            tool_use_id,
            tool_name,
            input,
        } => {
            json!({"type":"tool_call","call":{"type":"tool_use","id":tool_use_id,"name":tool_name,"input":serde_json::from_str::<Value>(&input).unwrap_or(Value::String(input))}})
        }
        ConversationEvent::ToolResult {
            tool_use_id,
            tool_name,
            output,
            is_error,
        } => {
            json!({"type":"tool_result","name":tool_name,"result":{"type":"tool_result","tool_use_id":tool_use_id,"content":output,"is_error":is_error}})
        }
        ConversationEvent::AgentEnd {
            session_id,
            interrupted,
            output,
        } => {
            json!({"type":"native_turn_end","session_id":session_id,"interrupted":interrupted,"output":output})
        }
    };
    emit(frame);
}
pub fn decide(request: &PermissionRequest) -> PermissionPromptDecision {
    let id = format!(
        "claw-approval-{}",
        NEXT_APPROVAL.fetch_add(1, Ordering::Relaxed)
    );
    emit(
        json!({"type":"permission","id":id,"tool":request.tool_name,"input":serde_json::from_str::<Value>(&request.input).unwrap_or(Value::String(request.input.clone())),"required_mode":request.required_mode.as_str(),"reason":request.reason}),
    );
    let Some(receiver) = APPROVALS.get() else {
        return PermissionPromptDecision::Deny {
            reason: "web approval transport unavailable".into(),
        };
    };
    loop {
        let packet = receiver
            .lock()
            .unwrap()
            .recv_timeout(std::time::Duration::from_secs(1));
        match packet {
            Ok(packet) if packet.get("id").and_then(Value::as_str) == Some(&id) => {
                return if matches!(
                    packet.get("decision").and_then(Value::as_str),
                    Some("once" | "session" | "allow")
                ) {
                    PermissionPromptDecision::Allow
                } else {
                    PermissionPromptDecision::Deny {
                        reason: "denied in the browser".into(),
                    }
                };
            }
            Ok(_) => continue,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if SIGNAL
                    .get()
                    .and_then(|s| s.lock().ok())
                    .and_then(|s| s.clone())
                    .is_some_and(|s| s.is_interrupted())
                {
                    return PermissionPromptDecision::Deny {
                        reason: "web turn interrupted".into(),
                    };
                }
            }
            Err(_) => {
                return PermissionPromptDecision::Deny {
                    reason: "web approval transport closed".into(),
                }
            }
        }
    }
}
pub fn run(cli: &mut crate::LiveCli) -> Result<(), Box<dyn std::error::Error>> {
    let (commands_tx, commands) = mpsc::channel::<Value>();
    let (approval_tx, approvals) = mpsc::channel::<Value>();
    let _ = APPROVALS.set(Mutex::new(approvals));
    std::thread::spawn(move || {
        for line in io::stdin().lock().lines() {
            let Ok(line) = line else { break };
            let Ok(packet) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            match packet.get("type").and_then(Value::as_str) {
                Some("permission") => {
                    let _ = approval_tx.send(packet);
                }
                Some("stop") => {
                    if let Some(signal) = SIGNAL
                        .get()
                        .and_then(|s| s.lock().ok())
                        .and_then(|s| s.clone())
                    {
                        signal.interrupt();
                    }
                }
                _ => {
                    if commands_tx.send(packet).is_err() {
                        break;
                    }
                }
            }
        }
        if let Some(signal) = SIGNAL
            .get()
            .and_then(|s| s.lock().ok())
            .and_then(|s| s.clone())
        {
            signal.interrupt();
        }
    });
    emit(json!({"type":"ready","native_session_id":cli.session.id}));
    for packet in commands {
        let kind = packet.get("type").and_then(Value::as_str).unwrap_or("");
        let text = packet.get("text").and_then(Value::as_str).unwrap_or("");
        if cli.runtime.session().messages.is_empty() {
            if let Some(history) = packet.get("history").and_then(Value::as_array) {
                for message in history {
                    let role = match message.get("role").and_then(Value::as_str) {
                        Some("user") => runtime::MessageRole::User,
                        Some("assistant") => runtime::MessageRole::Assistant,
                        _ => continue,
                    };
                    let blocks = message
                        .get("content")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .filter_map(|block| match block.get("type").and_then(Value::as_str) {
                            Some("text") => Some(runtime::ContentBlock::Text {
                                text: block.get("text")?.as_str()?.to_string(),
                            }),
                            Some("tool_use") => Some(runtime::ContentBlock::ToolUse {
                                id: block.get("id")?.as_str()?.to_string(),
                                name: block.get("name")?.as_str()?.to_string(),
                                input: block.get("input")?.to_string(),
                            }),
                            Some("tool_result") => Some(runtime::ContentBlock::ToolResult {
                                tool_use_id: block.get("tool_use_id")?.as_str()?.to_string(),
                                tool_name: String::new(),
                                output: block
                                    .get("content")?
                                    .as_str()
                                    .map(str::to_owned)
                                    .unwrap_or_else(|| block["content"].to_string()),
                                is_error: block
                                    .get("is_error")
                                    .and_then(Value::as_bool)
                                    .unwrap_or(false),
                            }),
                            _ => None,
                        })
                        .collect();
                    cli.runtime
                        .session_mut()
                        .push_message(runtime::ConversationMessage {
                            role,
                            blocks,
                            usage: None,
                        })?;
                }
            }
        }
        let result = match kind {
            "user" => {
                if text.starts_with('/') {
                    if let Ok(Some(command)) = commands::SlashCommand::parse(text) {
                        cli.handle_repl_command(command).map(|_| ())
                    } else {
                        cli.run_prompt_json(text)
                    }
                } else {
                    cli.run_prompt_json(text)
                }
            }
            "compact" => {
                let before = cli.runtime.session().messages.len();
                let result = cli.compact();
                if result.is_ok() {
                    emit(
                        json!({"type":"compact_done","beforeMessages":before,"afterMessages":cli.runtime.session().messages.len()}),
                    );
                }
                result
            }
            "shutdown" => break,
            _ => continue,
        };
        match result {
            Ok(()) => emit(
                json!({"type":"completed","session":serde_json::from_str::<Value>(&cli.runtime.session().to_json()?.render())?,"native_session_path":cli.session.path}),
            ),
            Err(error) => emit(json!({"type":"native_error","message":error.to_string()})),
        }
    }
    Ok(())
}
