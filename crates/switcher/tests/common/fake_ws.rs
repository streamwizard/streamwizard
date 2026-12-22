//! A fake ws-server: consumer sockets get pushed frames, bot sockets'
//! frames are kept; the token is checked on every dial.

#![allow(clippy::result_large_err)]

use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use switcher::token::{self, Scope};
use tokio::net::TcpListener;
use tokio::sync::broadcast;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};

use super::X;

pub struct FakeWs {
    pub addr: SocketAddr,
    push: broadcast::Sender<String>,
    /// `true`: freeze (hold the socket, never read or answer again).
    kill: broadcast::Sender<bool>,
    up: Arc<AtomicBool>,
    /// Frames the bot socket sent.
    pub status: Arc<Mutex<Vec<Value>>>,
    /// (role, scope) of every accepted dial.
    pub dials: Arc<Mutex<Vec<String>>>,
}

impl FakeWs {
    pub async fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (push, _) = broadcast::channel(16_384);
        let (kill, _) = broadcast::channel(4);
        let ws = Self {
            addr,
            push,
            kill,
            up: Arc::new(AtomicBool::new(true)),
            status: Arc::default(),
            dials: Arc::default(),
        };
        let (push, kill, up, status, dials) = (
            ws.push.clone(),
            ws.kill.clone(),
            ws.up.clone(),
            ws.status.clone(),
            ws.dials.clone(),
        );
        tokio::spawn(async move {
            while let Ok((tcp, _)) = listener.accept().await {
                if !up.load(Ordering::SeqCst) {
                    continue; // dropped: down
                }
                let (mut rx, mut killed) = (push.subscribe(), kill.subscribe());
                let (status, dials) = (status.clone(), dials.clone());
                tokio::spawn(async move {
                    let role = Arc::new(Mutex::new(String::new()));
                    let r = role.clone();
                    let check =
                        move |req: &Request, res: Response| -> Result<Response, ErrorResponse> {
                            let q = req.uri().query().unwrap_or_default().to_owned();
                            let scope = if q.contains("role=consumer") {
                                Scope::Consumer
                            } else {
                                Scope::Bot
                            };
                            let auth = req
                                .headers()
                                .get("authorization")
                                .and_then(|v| v.to_str().ok());
                            let ok = auth
                                .and_then(|a| a.strip_prefix("Bearer "))
                                .is_some_and(|t| token::verify(X, t, scope).is_ok());
                            if !ok || q.contains("token") {
                                let mut e = ErrorResponse::new(None);
                                *e.status_mut() =
                                    tokio_tungstenite::tungstenite::http::StatusCode::UNAUTHORIZED;
                                return Err(e);
                            }
                            *r.lock().unwrap() = q;
                            Ok(res)
                        };
                    let Ok(mut ws) = tokio_tungstenite::accept_hdr_async(tcp, check).await else {
                        return;
                    };
                    let q = role.lock().unwrap().clone();
                    dials.lock().unwrap().push(q.clone());
                    let consumer = q.contains("role=consumer");
                    loop {
                        tokio::select! {
                            f = rx.recv(), if consumer => match f {
                                Ok(f) => if ws.send(Message::text(f)).await.is_err() { return },
                                Err(broadcast::error::RecvError::Lagged(_)) => {}
                                Err(_) => return,
                            },
                            k = killed.recv() => {
                                if k == Ok(true) {
                                    // Half-open: open, but nothing answers.
                                    let _hold = ws;
                                    std::future::pending::<()>().await;
                                }
                                return;
                            }
                            m = ws.next() => match m {
                                Some(Ok(Message::Text(t))) => {
                                    status.lock().unwrap().push(serde_json::from_str(t.as_str()).unwrap());
                                }
                                Some(Ok(_)) => {}
                                _ => return,
                            },
                        }
                    }
                });
            }
        });
        ws
    }

    pub fn url(&self) -> String {
        format!("ws://{}", self.addr)
    }

    /// Sends `frame` to every consumer socket open now.
    pub fn push(&self, frame: String) {
        let _ = self.push.send(frame);
    }

    /// Drops every socket and refuses new ones until [`Self::start_again`].
    pub fn stop(&self) {
        self.up.store(false, Ordering::SeqCst);
        let _ = self.kill.send(false);
    }

    /// Every socket open now stops answering (pings too) but stays open.
    pub fn freeze(&self) {
        let _ = self.kill.send(true);
    }

    pub fn start_again(&self) {
        self.up.store(true, Ordering::SeqCst);
    }

    pub fn consumers(&self) -> usize {
        self.push.receiver_count()
    }

    pub fn statuses(&self, u: &str) -> Vec<Value> {
        let s = self.status.lock().unwrap();
        s.iter().filter(|f| f["userId"] == u).cloned().collect()
    }
}
