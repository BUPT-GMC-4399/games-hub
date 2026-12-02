use std::{collections::HashMap, future::pending, sync::Arc, time::Duration};

use futures_util::{SinkExt, StreamExt};
use poem::{
    IntoResponse, Request, Response, handler,
    http::{HeaderValue, StatusCode, header},
    web::{
        Data, Json, Path as PathParam,
        cookie::CookieJar,
        websocket::{Message, WebSocket, WebSocketConfig, WebSocketStream},
    },
};
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{
    sync::{Mutex, Semaphore, broadcast},
    time::{Instant, interval_at, timeout},
};
use uuid::Uuid;

use crate::{
    auth,
    error::{AppError, AppResult},
    state::AppState,
};

const TICKET_TTL: Duration = Duration::from_secs(30);
const MAX_PENDING_TICKETS: usize = 512;
const MAX_TICKETS_PER_USER: usize = 4;
const MAX_CONNECTIONS: usize = 256;
const MAX_ROOMS: usize = 128;
const MAX_MESSAGE_BYTES: usize = 8 * 1024;
const MAX_MESSAGES_PER_SECOND: u32 = 60;
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);
const SOCKET_TIMEOUT: Duration = Duration::from_secs(5);
const CODE_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH: usize = 8;

pub struct Multiplayer {
    tickets: Mutex<HashMap<Uuid, Ticket>>,
    rooms: Mutex<Rooms>,
    connections: Arc<Semaphore>,
}

struct Ticket {
    game_id: Uuid,
    user_id: Uuid,
    expires_at: Instant,
}

impl Multiplayer {
    pub fn new() -> Self {
        Self {
            tickets: Mutex::default(),
            rooms: Mutex::default(),
            connections: Arc::new(Semaphore::new(MAX_CONNECTIONS)),
        }
    }

    async fn take_ticket(&self, token: Uuid) -> Option<Uuid> {
        self.tickets
            .lock()
            .await
            .remove(&token)
            .filter(|ticket| ticket.expires_at > Instant::now())
            .map(|ticket| ticket.game_id)
    }
}

#[handler]
pub async fn issue_ticket(
    Data(state): Data<&AppState>,
    Data(multiplayer): Data<&Arc<Multiplayer>>,
    jar: &CookieJar,
    PathParam(slug): PathParam<String>,
    req: &Request,
) -> AppResult<Response> {
    // The same-origin parent sends this header. A cross-origin browser request would need CORS permission.
    if req
        .headers()
        .get("x-games-hub-multiplayer")
        .is_none_or(|value| value != "1")
    {
        return Err(AppError::forbidden(
            "multiplayer access requires the Games Hub play page",
        ));
    }
    let user = auth::current_user_opt(state, jar)
        .await?
        .ok_or_else(|| AppError::unauthorized("请先登录 Games Hub，再建立或加入房间"))?;
    let game_id: Uuid = sqlx::query_scalar(
        "SELECT id FROM games WHERE slug = $1 AND status = 'published' AND bundle_id IS NOT NULL",
    )
    .bind(slug)
    .fetch_optional(&state.db)
    .await?
    .ok_or_else(|| AppError::not_found("game not found"))?;

    let mut tickets = multiplayer.tickets.lock().await;
    let now = Instant::now();
    tickets.retain(|_, ticket| ticket.expires_at > now);
    if tickets.len() >= MAX_PENDING_TICKETS
        || tickets
            .values()
            .filter(|ticket| ticket.user_id == user.id)
            .count()
            >= MAX_TICKETS_PER_USER
    {
        return Err(AppError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "too many pending multiplayer tickets",
        ));
    }
    let token = Uuid::new_v4();
    tickets.insert(
        token,
        Ticket {
            game_id,
            user_id: user.id,
            expires_at: now + TICKET_TTL,
        },
    );
    let mut response = Json(json!({ "ticket": token })).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

#[handler]
pub async fn connect(
    Data(multiplayer): Data<&Arc<Multiplayer>>,
    req: &Request,
    ws: WebSocket,
) -> AppResult<impl IntoResponse> {
    if req
        .headers()
        .get(header::ORIGIN)
        .is_none_or(|origin| origin != "null")
    {
        return Err(AppError::forbidden(
            "multiplayer requires a sandboxed play frame",
        ));
    }
    let multiplayer = Arc::clone(multiplayer);
    let connection = Arc::clone(&multiplayer.connections)
        .try_acquire_owned()
        .map_err(|_| AppError::new(StatusCode::SERVICE_UNAVAILABLE, "multiplayer is busy"))?;
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_MESSAGE_BYTES))
        .max_frame_size(Some(MAX_MESSAGE_BYTES));
    Ok(ws.config(config).on_upgrade(move |socket| async move {
        let _connection = connection;
        run_connection(&multiplayer, socket).await;
    }))
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientMessage {
    Connect { ticket: Uuid },
    Create { max_players: usize },
    Join { code: String },
    Send { payload: Value },
    Leave,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ServerMessage {
    Ready {
        player_id: Uuid,
    },
    Room {
        code: String,
        members: Vec<Uuid>,
        max_players: usize,
    },
    Message {
        from: Uuid,
        payload: Value,
    },
    Left,
    Error {
        code: &'static str,
    },
}

impl ServerMessage {
    fn encode(&self) -> String {
        serde_json::to_string(self).expect("multiplayer events contain only JSON values")
    }
}

#[derive(Default)]
struct Rooms(HashMap<String, Room>);

struct Room {
    game_id: Uuid,
    max_players: usize,
    members: Vec<Uuid>,
    events: broadcast::Sender<String>,
}

impl Room {
    fn state(&self, code: &str) -> ServerMessage {
        ServerMessage::Room {
            code: code.to_owned(),
            members: self.members.clone(),
            max_players: self.max_players,
        }
    }
}

struct Membership {
    code: String,
    events: broadcast::Receiver<String>,
}

impl Rooms {
    fn command(
        &mut self,
        game_id: Uuid,
        player_id: Uuid,
        membership: &mut Option<Membership>,
        command: ClientMessage,
    ) -> Result<Option<ServerMessage>, &'static str> {
        match command {
            ClientMessage::Connect { .. } => Err("already_connected"),
            ClientMessage::Create { max_players } => {
                if membership.is_some() {
                    return Err("already_in_room");
                }
                if !(2..=4).contains(&max_players) {
                    return Err("invalid_capacity");
                }
                if self.0.len() >= MAX_ROOMS {
                    return Err("rooms_full");
                }
                let code = loop {
                    let mut rng = rand::thread_rng();
                    let code: String = (0..CODE_LENGTH)
                        .map(|_| char::from(CODE_ALPHABET[rng.gen_range(0..CODE_ALPHABET.len())]))
                        .collect();
                    if !self.0.contains_key(&code) {
                        break code;
                    }
                };
                let (events, receiver) = broadcast::channel(32);
                let room = Room {
                    game_id,
                    max_players,
                    members: vec![player_id],
                    events,
                };
                let event = room.state(&code);
                *membership = Some(Membership {
                    code: code.clone(),
                    events: receiver,
                });
                self.0.insert(code, room);
                Ok(Some(event))
            }
            ClientMessage::Join { code } => {
                if membership.is_some() {
                    return Err("already_in_room");
                }
                let code = code.trim().to_ascii_uppercase();
                let room = self
                    .0
                    .get_mut(&code)
                    .filter(|room| room.game_id == game_id)
                    .ok_or("room_not_found")?;
                if room.members.len() >= room.max_players {
                    return Err("room_full");
                }
                room.members.push(player_id);
                let event = room.state(&code);
                let _ = room.events.send(event.encode());
                *membership = Some(Membership {
                    code,
                    events: room.events.subscribe(),
                });
                Ok(Some(event))
            }
            ClientMessage::Send { payload } => {
                let current = membership.as_ref().ok_or("not_in_room")?;
                let room = self.0.get(&current.code).ok_or("room_not_found")?;
                let _ = room.events.send(
                    ServerMessage::Message {
                        from: player_id,
                        payload,
                    }
                    .encode(),
                );
                Ok(None)
            }
            ClientMessage::Leave => {
                self.leave(player_id, membership);
                Ok(Some(ServerMessage::Left))
            }
        }
    }

    fn leave(&mut self, player_id: Uuid, membership: &mut Option<Membership>) {
        let Some(Membership { code, .. }) = membership.take() else {
            return;
        };
        let Some(room) = self.0.get_mut(&code) else {
            return;
        };
        room.members.retain(|member| *member != player_id);
        if room.members.is_empty() {
            self.0.remove(&code);
        } else {
            let _ = room.events.send(room.state(&code).encode());
        }
    }
}

async fn send(socket: &mut WebSocketStream, message: Message) -> bool {
    matches!(
        timeout(SOCKET_TIMEOUT, socket.send(message)).await,
        Ok(Ok(()))
    )
}

async fn run_connection(multiplayer: &Multiplayer, mut socket: WebSocketStream) {
    let first_message = timeout(SOCKET_TIMEOUT, socket.next()).await;
    let game_id = if let Ok(Some(Ok(Message::Text(text)))) = first_message
        && let Ok(ClientMessage::Connect { ticket }) = serde_json::from_str(&text)
    {
        multiplayer.take_ticket(ticket).await
    } else {
        None
    };
    let Some(game_id) = game_id else {
        send(
            &mut socket,
            Message::Text(
                ServerMessage::Error {
                    code: "invalid_ticket",
                }
                .encode(),
            ),
        )
        .await;
        return;
    };
    let player_id = Uuid::new_v4();
    if !send(
        &mut socket,
        Message::Text(ServerMessage::Ready { player_id }.encode()),
    )
    .await
    {
        return;
    }

    let mut membership: Option<Membership> = None;
    let mut last_seen = Instant::now();
    let mut heartbeat = interval_at(last_seen + HEARTBEAT_INTERVAL, HEARTBEAT_INTERVAL);
    let mut window_start = last_seen;
    let mut received = 0;
    loop {
        let outgoing = tokio::select! {
            incoming = socket.next() => {
                last_seen = Instant::now();
                if last_seen.duration_since(window_start) >= Duration::from_secs(1) {
                    window_start = last_seen;
                    received = 0;
                }
                received += 1;
                if received > MAX_MESSAGES_PER_SECOND {
                    send(&mut socket, Message::Text(ServerMessage::Error { code: "rate_limited" }.encode())).await;
                    break;
                }
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        let event = match serde_json::from_str(&text) {
                            Ok(command) => multiplayer.rooms.lock().await.command(game_id, player_id, &mut membership, command),
                            Err(_) => Err("invalid_message"),
                        };
                        match event {
                            Ok(Some(event)) => Message::Text(event.encode()),
                            Ok(None) => continue,
                            Err(code) => Message::Text(ServerMessage::Error { code }.encode()),
                        }
                    }
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                    Some(Ok(Message::Binary(_))) => Message::Text(ServerMessage::Error { code: "invalid_message" }.encode()),
                    _ => break,
                }
            }
            event = async {
                match &mut membership {
                    Some(current) => current.events.recv().await,
                    None => pending().await,
                }
            } => match event {
                Ok(text) => Message::Text(text),
                Err(_) => break,
            },
            _ = heartbeat.tick() => {
                if last_seen.elapsed() >= 3 * HEARTBEAT_INTERVAL {
                    break;
                }
                Message::Ping(Vec::new())
            }
        };
        if !send(&mut socket, outgoing).await {
            break;
        }
    }
    multiplayer
        .rooms
        .lock()
        .await
        .leave(player_id, &mut membership);
    let _ = timeout(SOCKET_TIMEOUT, socket.close()).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn tickets_are_single_use_and_expire() {
        let multiplayer = Multiplayer::new();
        let token = Uuid::new_v4();
        let expired = Uuid::new_v4();
        let game_id = Uuid::new_v4();
        let user_id = Uuid::new_v4();
        for (token, expires_at) in [
            (token, Instant::now() + TICKET_TTL),
            (expired, Instant::now()),
        ] {
            multiplayer.tickets.lock().await.insert(
                token,
                Ticket {
                    game_id,
                    user_id,
                    expires_at,
                },
            );
        }
        assert_eq!(multiplayer.take_ticket(token).await, Some(game_id));
        assert_eq!(multiplayer.take_ticket(token).await, None);
        assert_eq!(multiplayer.take_ticket(expired).await, None);
    }

    #[test]
    fn rooms_isolate_games_relay_messages_and_remove_empty_rooms() {
        let mut rooms = Rooms::default();
        let (game, host_id, guest_id) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let (mut host, mut guest, mut outsider) = (None, None, None);
        let Some(ServerMessage::Room { code, members, .. }) = rooms
            .command(
                game,
                host_id,
                &mut host,
                ClientMessage::Create { max_players: 2 },
            )
            .unwrap()
        else {
            panic!("expected a room")
        };
        assert_eq!(members, [host_id]);

        let join = || ClientMessage::Join { code: code.clone() };
        assert!(matches!(
            rooms.command(Uuid::new_v4(), guest_id, &mut outsider, join()),
            Err("room_not_found")
        ));
        assert!(
            matches!(rooms.command(game, guest_id, &mut guest, join()), Ok(Some(ServerMessage::Room { members, .. })) if members == [host_id, guest_id])
        );
        assert!(matches!(
            rooms.command(game, Uuid::new_v4(), &mut outsider, join()),
            Err("room_full")
        ));

        let payload = json!({"move": 4});
        rooms
            .command(
                game,
                host_id,
                &mut host,
                ClientMessage::Send {
                    payload: payload.clone(),
                },
            )
            .unwrap();
        let event = guest.as_mut().unwrap().events.try_recv().unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&event).unwrap(),
            json!({"type": "message", "from": host_id, "payload": payload})
        );

        rooms.leave(host_id, &mut host);
        let event = guest.as_mut().unwrap().events.try_recv().unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&event).unwrap()["members"],
            json!([guest_id])
        );
        rooms.leave(guest_id, &mut guest);
        assert!(rooms.0.is_empty());
    }
}
