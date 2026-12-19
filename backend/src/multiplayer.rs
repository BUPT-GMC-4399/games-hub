pub mod voice;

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
    sync::{Mutex, Semaphore, broadcast, watch},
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
const DEFAULT_ROOM_LIMIT: usize = 4;
const LARGE_ROOM_LIMIT: usize = 8;
const MAX_ROOM_METADATA_BYTES: usize = 1024;
const MAX_MESSAGE_BYTES: usize = 8 * 1024;
const MAX_MESSAGES_PER_SECOND: u32 = 60;
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);
const SOCKET_TIMEOUT: Duration = Duration::from_secs(5);
const CODE_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_LENGTH: usize = 8;
const PARTICIPATION_TTL: Duration = Duration::from_secs(6 * 3600);
const PARTICIPATION_LIMIT: usize = 4096;

pub struct Multiplayer {
    tickets: Mutex<HashMap<Uuid, Ticket>>,
    recent: Mutex<HashMap<Uuid, Participation>>,
    rooms: Mutex<Rooms>,
    connections: Arc<Semaphore>,
    voice: voice::Hub,
}

// A ready.player_id alone proves nothing. Only a successful create/join
// establishes that this session's account participated in this game.
struct Participation {
    game: Uuid,
    user: Uuid,
    at: Instant,
}

struct Ticket {
    game_id: Uuid,
    user_id: Uuid,
    expires_at: Instant,
    voice: watch::Sender<voice::Location>,
}

impl Multiplayer {
    pub fn configured(limit: Option<&str>) -> anyhow::Result<Self> {
        let mut hub = Self::new();
        let max_players = match limit {
            None | Some("4") => DEFAULT_ROOM_LIMIT,
            Some("8") => LARGE_ROOM_LIMIT,
            _ => anyhow::bail!("MULTIPLAYER_MAX_PLAYERS must be 4 or 8"),
        };
        hub.rooms.get_mut().max_players = max_players;
        tracing::info!(max_players, "multiplayer room capacity");
        Ok(hub)
    }

    pub fn new() -> Self {
        Self {
            tickets: Mutex::default(),
            recent: Mutex::default(),
            rooms: Mutex::default(),
            connections: Arc::new(Semaphore::new(MAX_CONNECTIONS)),
            voice: voice::Hub::new(),
        }
    }

    async fn take_ticket(&self, token: Uuid) -> Option<Ticket> {
        self.tickets
            .lock()
            .await
            .remove(&token)
            .filter(|ticket| ticket.expires_at > Instant::now())
    }

    pub(crate) async fn remember_player(&self, player: Uuid, game: Uuid, user: Uuid) {
        let mut recent = self.recent.lock().await;
        if recent.len() >= PARTICIPATION_LIMIT && !recent.contains_key(&player) {
            recent.retain(|_, entry| entry.at.elapsed() < PARTICIPATION_TTL);
            if recent.len() >= PARTICIPATION_LIMIT
                && let Some((&oldest, _)) = recent.iter().min_by_key(|(_, entry)| entry.at)
            {
                recent.remove(&oldest);
            }
        }
        recent.insert(
            player,
            Participation {
                game,
                user,
                at: Instant::now(),
            },
        );
    }

    pub(crate) async fn participated(&self, player: Uuid, game: Uuid, user: Uuid) -> bool {
        self.recent.lock().await.get(&player).is_some_and(|entry| {
            entry.game == game && entry.user == user && entry.at.elapsed() < PARTICIPATION_TTL
        })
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
    let expires_at = now + TICKET_TTL;
    let (voice_ticket, voice) = multiplayer.voice.issue(expires_at).await;
    tickets.insert(
        token,
        Ticket {
            game_id,
            user_id: user.id,
            expires_at,
            voice,
        },
    );
    let mut response =
        Json(json!({ "ticket": token, "voice_ticket": voice_ticket })).into_response();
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
    Connect {
        ticket: Uuid,
    },
    Create {
        max_players: usize,
        #[serde(default)]
        public: bool,
        #[serde(default)]
        metadata: Option<Value>,
    },
    ListRooms,
    Join {
        code: String,
    },
    Send {
        payload: Value,
    },
    Leave,
}

#[derive(Serialize)]
struct PublicRoomInfo {
    code: String,
    member_count: usize,
    max_players: usize,
    host_id: Uuid,
    metadata: Option<Value>,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ServerMessage {
    Ready {
        player_id: Uuid,
    },
    Room {
        code: String,
        host_id: Uuid,
        public: bool,
        members: Vec<Uuid>,
        max_players: usize,
        metadata: Option<Value>,
    },
    Rooms {
        rooms: Vec<PublicRoomInfo>,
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

struct Rooms {
    by_code: HashMap<String, Room>,
    max_players: usize,
}

impl Default for Rooms {
    fn default() -> Self {
        Self {
            by_code: HashMap::new(),
            max_players: DEFAULT_ROOM_LIMIT,
        }
    }
}

struct Room {
    game_id: Uuid,
    host_id: Uuid,
    public: bool,
    max_players: usize,
    metadata: Option<Value>,
    members: Vec<Uuid>,
    events: broadcast::Sender<String>,
    voice: voice::Room,
}

impl Room {
    fn state(&self, code: &str) -> ServerMessage {
        ServerMessage::Room {
            code: code.to_owned(),
            host_id: self.host_id,
            public: self.public,
            members: self.members.clone(),
            max_players: self.max_players,
            metadata: self.metadata.clone(),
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
            ClientMessage::Create {
                max_players,
                public,
                metadata,
            } => {
                if membership.is_some() {
                    return Err("already_in_room");
                }
                if !(2..=self.max_players).contains(&max_players) {
                    return Err("invalid_capacity");
                }
                if let Some(ref meta) = metadata {
                    let Ok(serialized) = serde_json::to_string(meta) else {
                        return Err("invalid_message");
                    };
                    if serialized.len() > MAX_ROOM_METADATA_BYTES {
                        return Err("metadata_too_large");
                    }
                }
                if self.by_code.len() >= MAX_ROOMS {
                    return Err("rooms_full");
                }
                let code = loop {
                    let mut rng = rand::thread_rng();
                    let code: String = (0..CODE_LENGTH)
                        .map(|_| char::from(CODE_ALPHABET[rng.gen_range(0..CODE_ALPHABET.len())]))
                        .collect();
                    if !self.by_code.contains_key(&code) {
                        break code;
                    }
                };
                // A single bounded ring per room, not per listener. In a large
                // room allow simultaneous chunk bursts, receipts and state updates.
                let large = max_players > DEFAULT_ROOM_LIMIT;
                let (events, receiver) = broadcast::channel(if large { 128 } else { 32 });
                let room = Room {
                    game_id,
                    host_id: player_id,
                    public,
                    max_players,
                    metadata,
                    members: vec![player_id],
                    events,
                    voice: voice::Room::new(large),
                };
                let event = room.state(&code);
                *membership = Some(Membership {
                    code: code.clone(),
                    events: receiver,
                });
                self.by_code.insert(code, room);
                Ok(Some(event))
            }
            ClientMessage::ListRooms => {
                let mut rooms: Vec<PublicRoomInfo> = self
                    .by_code
                    .iter()
                    .filter(|(_, room)| {
                        room.game_id == game_id
                            && room.public
                            && room.members.len() < room.max_players
                    })
                    .map(|(code, room)| PublicRoomInfo {
                        code: code.clone(),
                        member_count: room.members.len(),
                        max_players: room.max_players,
                        host_id: room.host_id,
                        metadata: room.metadata.clone(),
                    })
                    .collect();
                rooms.sort_by(|a, b| a.code.cmp(&b.code));
                Ok(Some(ServerMessage::Rooms { rooms }))
            }
            ClientMessage::Join { code } => {
                if membership.is_some() {
                    return Err("already_in_room");
                }
                let code = code.trim().to_ascii_uppercase();
                let room = self
                    .by_code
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
                let room = self.by_code.get(&current.code).ok_or("room_not_found")?;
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
        let Some(room) = self.by_code.get_mut(&code) else {
            return;
        };
        room.members.retain(|member| *member != player_id);
        if room.members.is_empty() {
            self.by_code.remove(&code);
        } else {
            if room.host_id == player_id {
                room.host_id = room.members[0];
            }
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
    let ticket = if let Ok(Some(Ok(Message::Text(text)))) = first_message
        && let Ok(ClientMessage::Connect { ticket }) = serde_json::from_str(&text)
    {
        multiplayer.take_ticket(ticket).await
    } else {
        None
    };
    let Some(Ticket {
        game_id,
        user_id,
        voice,
        ..
    }) = ticket
    else {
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
    voice.send_replace(voice::Location::Lobby);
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
                            Ok(command) => {
                                let mut rooms = multiplayer.rooms.lock().await;
                                let result = rooms.command(game_id, player_id, &mut membership, command);
                                match &result {
                                    Ok(Some(ServerMessage::Room { code, .. })) => {
                                        voice.send_replace(rooms.by_code[code].voice.seat(code, player_id));
                                    }
                                    Ok(Some(ServerMessage::Left)) => {
                                        voice.send_replace(voice::Location::Lobby);
                                    }
                                    _ => {}
                                }
                                result
                            }
                            Err(_) => Err("invalid_message"),
                        };
                        match event {
                            Ok(Some(event)) => {
                                if matches!(event, ServerMessage::Room { .. }) {
                                    multiplayer.remember_player(player_id, game_id, user_id).await;
                                }
                                Message::Text(event.encode())
                            }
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
    drop(voice);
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
    async fn participation_is_scoped_expiring_and_bounded() {
        let multiplayer = Multiplayer::new();
        let (player, game, user) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        assert!(!multiplayer.participated(player, game, user).await);
        multiplayer.remember_player(player, game, user).await;
        assert!(multiplayer.participated(player, game, user).await);
        assert!(!multiplayer.participated(player, Uuid::new_v4(), user).await);
        assert!(!multiplayer.participated(player, game, Uuid::new_v4()).await);
        multiplayer.recent.lock().await.get_mut(&player).unwrap().at -= PARTICIPATION_TTL;
        assert!(!multiplayer.participated(player, game, user).await);
        for _ in 0..=PARTICIPATION_LIMIT {
            multiplayer
                .remember_player(Uuid::new_v4(), game, user)
                .await;
        }
        let recent = multiplayer.recent.lock().await;
        assert_eq!(recent.len(), PARTICIPATION_LIMIT);
        assert!(!recent.contains_key(&player));
    }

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
                    voice: watch::channel(voice::Location::Pending).0,
                },
            );
        }
        assert_eq!(
            multiplayer.take_ticket(token).await.unwrap().game_id,
            game_id
        );
        assert!(multiplayer.take_ticket(token).await.is_none());
        assert!(multiplayer.take_ticket(expired).await.is_none());
    }

    #[test]
    fn large_rooms_require_opt_in_and_keep_each_games_requested_capacity() {
        assert!(Multiplayer::configured(Some("9")).is_err());
        for (config, limit) in [(None, 4), (Some("4"), 4), (Some("8"), 8)] {
            let mut hub = Multiplayer::configured(config).unwrap();
            let rooms = hub.rooms.get_mut();
            let game = Uuid::new_v4();
            for max_players in [1, 9, 8, 7, 6, 5, 4, 3, 2] {
                let mut host = None;
                let player = Uuid::new_v4();
                let result = rooms.command(
                    game,
                    player,
                    &mut host,
                    ClientMessage::Create {
                        max_players,
                        public: true,
                        metadata: None,
                    },
                );
                if !(2..=limit).contains(&max_players) {
                    assert!(matches!(result, Err("invalid_capacity")));
                    assert!(host.is_none());
                    continue;
                }
                let Some(ServerMessage::Room {
                    code,
                    max_players: capacity,
                    ..
                }) = result.unwrap()
                else {
                    panic!("expected a room");
                };
                assert_eq!(capacity, max_players);
                let join = || ClientMessage::Join { code: code.clone() };
                let mut guests = Vec::new();
                for _ in 1..max_players {
                    let mut guest = None;
                    rooms
                        .command(game, Uuid::new_v4(), &mut guest, join())
                        .unwrap();
                    guests.push(guest);
                }
                assert!(matches!(
                    rooms.command(game, Uuid::new_v4(), &mut None, join()),
                    Err("room_full")
                ));
                assert!(
                    matches!(rooms.command(game, Uuid::new_v4(), &mut None, ClientMessage::ListRooms),
                    Ok(Some(ServerMessage::Rooms { rooms })) if rooms.is_empty())
                );
                rooms.leave(player, &mut host);
                assert!(
                    matches!(rooms.command(game, Uuid::new_v4(), &mut host, join()),
                    Ok(Some(ServerMessage::Room { members, host_id, .. })) if members.len()==max_players && host_id==members[0] && host_id!=player)
                );
                rooms.by_code.clear();
            }
        }
    }

    #[test]
    fn large_room_absorbs_simultaneous_bursts_in_order() {
        let mut hub = Multiplayer::configured(Some("8")).unwrap();
        let rooms = hub.rooms.get_mut();
        let game = Uuid::new_v4();
        let mut seats: Vec<_> = (0..8).map(|_| (Uuid::new_v4(), None)).collect();
        let mut code = String::new();
        for (id, member) in &mut seats {
            let request = if code.is_empty() {
                ClientMessage::Create {
                    max_players: 8,
                    public: false,
                    metadata: None,
                }
            } else {
                ClientMessage::Join { code: code.clone() }
            };
            rooms.command(game, *id, member, request).unwrap();
            code.clone_from(&member.as_ref().unwrap().code);
        }
        for (_, seat) in &mut seats {
            while seat.as_mut().unwrap().events.try_recv().is_ok() {}
        }
        let mut expected = Vec::new();
        for seq in 0..10 {
            for (id, seat) in &mut seats {
                let payload = json!({"part":seq,"chunk":"x".repeat(6300)});
                expected.push(
                    ServerMessage::Message {
                        from: *id,
                        payload: payload.clone(),
                    }
                    .encode(),
                );
                rooms
                    .command(game, *id, seat, ClientMessage::Send { payload })
                    .unwrap();
            }
        }
        for (_, seat) in seats {
            let mut events = seat.unwrap().events;
            for message in &expected {
                assert_eq!(&events.try_recv().unwrap(), message);
            }
        }
    }

    #[test]
    fn rooms_isolate_games_relay_messages_and_remove_empty_rooms() {
        let mut rooms = Rooms::default();
        let (game, host_id, guest_id) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let (mut host, mut guest, mut outsider) = (None, None, None);
        let Some(ServerMessage::Room {
            code,
            host_id: room_host,
            public,
            members,
            metadata,
            ..
        }) = rooms
            .command(
                game,
                host_id,
                &mut host,
                ClientMessage::Create {
                    max_players: 2,
                    public: false,
                    metadata: None,
                },
            )
            .unwrap()
        else {
            panic!("expected a room")
        };
        assert_eq!(room_host, host_id);
        assert!(!public);
        assert_eq!(members, [host_id]);
        assert_eq!(metadata, None);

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
        let event_json = serde_json::from_str::<Value>(&event).unwrap();
        assert_eq!(event_json["members"], json!([guest_id]));
        assert_eq!(event_json["host_id"], json!(guest_id));
        rooms.leave(guest_id, &mut guest);
        assert!(rooms.by_code.is_empty());
    }

    #[test]
    fn legacy_create_defaults_to_private_without_metadata() {
        let mut rooms = Rooms::default();
        let (game, host_id) = (Uuid::new_v4(), Uuid::new_v4());
        let mut host = None;
        let cmd: ClientMessage =
            serde_json::from_str(r#"{"type":"create","max_players":3}"#).unwrap();

        let Some(event) = rooms.command(game, host_id, &mut host, cmd).unwrap() else {
            panic!("expected room response")
        };
        let encoded = serde_json::to_value(&event).unwrap();
        assert_eq!(encoded["type"], "room");
        assert_eq!(encoded["host_id"], json!(host_id));
        assert_eq!(encoded["public"], false);
        assert_eq!(encoded["max_players"], 3);
        assert_eq!(encoded["members"], json!([host_id]));
        assert_eq!(encoded["metadata"], Value::Null);
    }

    #[test]
    fn list_rooms_filters_by_game_visibility_and_capacity() {
        let mut rooms = Rooms::default();
        let (game_a, game_b) = (Uuid::new_v4(), Uuid::new_v4());
        let (host_a1, host_a2, host_a3, host_b) = (
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
        );
        let (mut m1, mut m2, mut m3, mut m4, mut guest) = (None, None, None, None, None);

        // Public open room in game A with metadata
        let meta = json!({"mode": "ranked", "map": "arena"});
        let Some(ServerMessage::Room {
            code: public_open_code,
            ..
        }) = rooms
            .command(
                game_a,
                host_a1,
                &mut m1,
                ClientMessage::Create {
                    max_players: 4,
                    public: true,
                    metadata: Some(meta.clone()),
                },
            )
            .unwrap()
        else {
            panic!("expected room")
        };

        // Private room in game A (must not appear in list_rooms)
        rooms
            .command(
                game_a,
                host_a2,
                &mut m2,
                ClientMessage::Create {
                    max_players: 2,
                    public: false,
                    metadata: Some(json!({"secret": true})),
                },
            )
            .unwrap();

        // Public room in game A that becomes full (must not appear once full)
        let Some(ServerMessage::Room {
            code: public_full_code,
            ..
        }) = rooms
            .command(
                game_a,
                host_a3,
                &mut m3,
                ClientMessage::Create {
                    max_players: 2,
                    public: true,
                    metadata: None,
                },
            )
            .unwrap()
        else {
            panic!("expected room")
        };
        rooms
            .command(
                game_a,
                Uuid::new_v4(),
                &mut guest,
                ClientMessage::Join {
                    code: public_full_code,
                },
            )
            .unwrap();

        // Public room in game B (must not appear for game A)
        rooms
            .command(
                game_b,
                host_b,
                &mut m4,
                ClientMessage::Create {
                    max_players: 4,
                    public: true,
                    metadata: Some(json!({"other": true})),
                },
            )
            .unwrap();

        let mut querier = None;
        let list_cmd: ClientMessage = serde_json::from_str(r#"{"type":"list_rooms"}"#).unwrap();
        let Some(response) = rooms
            .command(game_a, Uuid::new_v4(), &mut querier, list_cmd)
            .unwrap()
        else {
            panic!("expected rooms list")
        };
        assert!(querier.is_none());

        let encoded = serde_json::to_value(&response).unwrap();
        assert_eq!(
            encoded,
            json!({
                "type": "rooms",
                "rooms": [{
                    "code": public_open_code,
                    "member_count": 1,
                    "max_players": 4,
                    "host_id": host_a1,
                    "metadata": meta,
                }]
            })
        );
    }

    #[test]
    fn create_rejects_oversized_metadata_and_accepts_within_limit() {
        let mut rooms = Rooms::default();
        let game = Uuid::new_v4();
        let player = Uuid::new_v4();
        let mut membership = None;

        // JSON string `"aaaa..."` has 2 quote bytes + inner bytes.
        let exact_fit = Value::String("a".repeat(MAX_ROOM_METADATA_BYTES - 2));
        assert_eq!(
            serde_json::to_string(&exact_fit).unwrap().len(),
            MAX_ROOM_METADATA_BYTES
        );
        let too_large = Value::String("a".repeat(MAX_ROOM_METADATA_BYTES - 1));
        assert_eq!(
            serde_json::to_string(&too_large).unwrap().len(),
            MAX_ROOM_METADATA_BYTES + 1
        );

        let err = rooms
            .command(
                game,
                player,
                &mut membership,
                ClientMessage::Create {
                    max_players: 2,
                    public: true,
                    metadata: Some(too_large),
                },
            )
            .err()
            .unwrap();
        assert_eq!(err, "metadata_too_large");
        assert!(membership.is_none());
        assert!(rooms.by_code.is_empty());

        let created = rooms.command(
            game,
            player,
            &mut membership,
            ClientMessage::Create {
                max_players: 2,
                public: true,
                metadata: Some(exact_fit),
            },
        );
        assert!(created.is_ok());
        assert!(membership.is_some());
    }

    #[test]
    fn host_transfers_in_join_order_only_when_host_leaves() {
        let mut rooms = Rooms::default();
        let game = Uuid::new_v4();
        let (p1, p2, p3) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let (mut m1, mut m2, mut m3) = (None, None, None);

        let Some(ServerMessage::Room { code, .. }) = rooms
            .command(
                game,
                p1,
                &mut m1,
                ClientMessage::Create {
                    max_players: 4,
                    public: true,
                    metadata: Some(json!({"title": "Match"})),
                },
            )
            .unwrap()
        else {
            panic!("expected room")
        };

        rooms
            .command(
                game,
                p2,
                &mut m2,
                ClientMessage::Join { code: code.clone() },
            )
            .unwrap();
        rooms
            .command(game, p3, &mut m3, ClientMessage::Join { code })
            .unwrap();
        // Drain join broadcasts
        while m2.as_mut().unwrap().events.try_recv().is_ok() {}
        while m3.as_mut().unwrap().events.try_recv().is_ok() {}

        // Non-host p3 leaves: host_id stays p1
        rooms.leave(p3, &mut m3);
        let ev = serde_json::from_str::<Value>(&m2.as_mut().unwrap().events.try_recv().unwrap())
            .unwrap();
        assert_eq!(ev["host_id"], json!(p1));
        assert_eq!(ev["members"], json!([p1, p2]));

        // Host p1 leaves: host_id transfers to p2
        rooms.leave(p1, &mut m1);
        let ev = serde_json::from_str::<Value>(&m2.as_mut().unwrap().events.try_recv().unwrap())
            .unwrap();
        assert_eq!(ev["host_id"], json!(p2));
        assert_eq!(ev["members"], json!([p2]));
    }
}
