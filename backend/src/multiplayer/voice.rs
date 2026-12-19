//! The play page and its sandbox get separate, paired capabilities. Only the
//! game connection can move the player, only the play page can join voice.
use super::*;
use tokio::time::timeout_at;

const FRAME_BYTES: usize = 640; // 20 ms of 16 kHz, mono, signed 16-bit PCM
const MAX_VOICE_MESSAGES_PER_SECOND: u32 = 80;
const MAX_AUDIO_AGE: Duration = Duration::from_millis(160);

pub(super) struct Hub {
    tickets: Mutex<HashMap<Uuid, (Instant, watch::Receiver<Location>)>>,
    connections: Arc<Semaphore>,
}

impl Hub {
    pub(super) fn new() -> Self {
        Self {
            tickets: Mutex::default(),
            connections: Arc::new(Semaphore::new(MAX_CONNECTIONS)),
        }
    }

    pub(super) async fn issue(&self, expires: Instant) -> (Uuid, watch::Sender<Location>) {
        let mut tickets = self.tickets.lock().await;
        let now = Instant::now();
        tickets.retain(|_, (until, rx)| *until > now && rx.has_changed().is_ok());
        let token = Uuid::new_v4();
        let (tx, rx) = watch::channel(Location::Pending);
        tickets.insert(token, (expires, rx));
        (token, tx)
    }

    async fn take(&self, token: Uuid) -> Option<watch::Receiver<Location>> {
        let (until, mut rx) = self.tickets.lock().await.remove(&token)?;
        if until <= Instant::now() {
            return None;
        }
        // Either socket may authenticate first. An unused game ticket must not
        // keep an idle voice socket alive after the ticket deadline.
        timeout_at(until, rx.wait_for(|loc| !matches!(loc, Location::Pending)))
            .await
            .ok()?
            .ok()?;
        Some(rx)
    }
}

#[derive(Clone)]
pub(super) enum Location {
    Pending,
    Lobby,
    Seated {
        room: Room,
        code: String,
        player: Uuid,
        session: Uuid,
    },
}

#[derive(Clone)]
pub(super) struct Room(broadcast::Sender<Event>);

impl Room {
    pub(super) fn new(large: bool) -> Self {
        // Eight microphones at 50 frames/s share this ring. Keep ~160 ms
        // at full load. The age guard also bounds latency with fewer talkers.
        Self(broadcast::channel(if large { 64 } else { 32 }).0)
    }

    pub(super) fn seat(&self, code: &str, player: Uuid) -> Location {
        Location::Seated {
            room: self.clone(),
            code: code.to_owned(),
            player,
            session: Uuid::new_v4(),
        }
    }
}

#[derive(Clone)]
enum Event {
    Presence,
    Audio(Uuid, Instant, Arc<[u8]>),
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Command {
    Join { session: Uuid },
    Leave,
}

struct Call {
    room: Room,
    player: Uuid,
    prefix: String,
    events: Option<broadcast::Receiver<Event>>,
}

impl Drop for Call {
    fn drop(&mut self) {
        drop(self.events.take());
        let _ = self.room.0.send(Event::Presence);
    }
}

impl Call {
    fn join(location: &Location, requested: Uuid) -> Option<Self> {
        let Location::Seated {
            room,
            player,
            session,
            ..
        } = location
        else {
            return None;
        };
        if *session != requested {
            return None;
        }
        let events = room.0.subscribe();
        let _ = room.0.send(Event::Presence);
        Some(Self {
            room: room.clone(),
            player: *player,
            prefix: player.to_string(),
            events: Some(events),
        })
    }

    fn publish(&self, pcm: Vec<u8>) {
        if pcm.len() == FRAME_BYTES {
            // Reuse the sender prefix and packet across all listeners.
            let mut frame = Vec::with_capacity(36 + FRAME_BYTES);
            frame.extend_from_slice(self.prefix.as_bytes());
            frame.extend_from_slice(&pcm);
            let _ = self
                .room
                .0
                .send(Event::Audio(self.player, Instant::now(), frame.into()));
        }
    }

    async fn next(&mut self) -> Message {
        let events = self.events.as_mut().expect("active subscription");
        loop {
            match events.recv().await {
                Ok(Event::Presence) | Err(broadcast::error::RecvError::Lagged(_)) => {
                    return Message::Text(
                        json!({"type":"listeners","count": self.room.0.receiver_count()})
                            .to_string(),
                    );
                }
                Ok(Event::Audio(from, at, frame))
                    if from != self.player && at.elapsed() <= MAX_AUDIO_AGE =>
                {
                    return Message::Binary(frame.to_vec());
                }
                Ok(Event::Audio(..)) => continue,
                Err(broadcast::error::RecvError::Closed) => unreachable!("call retains sender"),
            }
        }
    }
}

fn valid_origin(origin: &str, host: &str) -> bool {
    origin
        .strip_prefix("https://")
        .or_else(|| origin.strip_prefix("http://"))
        .is_some_and(|authority| !host.is_empty() && authority.eq_ignore_ascii_case(host))
}

#[handler]
pub async fn connect(
    Data(multiplayer): Data<&Arc<Multiplayer>>,
    req: &Request,
    ws: WebSocket,
) -> AppResult<impl IntoResponse> {
    let header = |name| {
        req.headers()
            .get(name)
            .and_then(|h| h.to_str().ok())
            .unwrap_or("")
    };
    if !valid_origin(header(header::ORIGIN), header(header::HOST)) {
        return Err(AppError::forbidden(
            "voice requires the Games Hub play page",
        ));
    }
    let multiplayer = Arc::clone(multiplayer);
    let permit = Arc::clone(&multiplayer.voice.connections)
        .try_acquire_owned()
        .map_err(|_| AppError::new(StatusCode::SERVICE_UNAVAILABLE, "voice is busy"))?;
    let config = WebSocketConfig::default()
        .max_message_size(Some(FRAME_BYTES))
        .max_frame_size(Some(FRAME_BYTES));
    Ok(ws.config(config).on_upgrade(move |mut socket| async move {
        let _permit = permit;
        if let Ok(Some(Ok(Message::Text(text)))) = timeout(SOCKET_TIMEOUT, socket.next()).await
            && let Ok(ClientMessage::Connect { ticket }) = serde_json::from_str(&text)
            && let Some(location) = multiplayer.voice.take(ticket).await
        {
            relay(&mut socket, location).await;
        }
        let _ = timeout(SOCKET_TIMEOUT, socket.close()).await;
    }))
}

async fn relay(socket: &mut WebSocketStream, mut location: watch::Receiver<Location>) {
    let mut call: Option<Call> = None;
    let mut last_seen = Instant::now();
    let mut heartbeat = interval_at(last_seen + HEARTBEAT_INTERVAL, HEARTBEAT_INTERVAL);
    let mut window_start = last_seen;
    let mut received = 0;
    location.mark_changed();
    loop {
        let outgoing = tokio::select! {
            biased;
            changed = location.changed() => {
                call = None;
                if changed.is_err() {
                    send(socket, Message::close_with(1000u16, "game disconnected")).await;
                    break;
                }
                match &*location.borrow_and_update() {
                    Location::Seated { code, player, session, .. } => Message::Text(
                        json!({"type":"room","code":code,"player_id":player,"session":session}).to_string()
                    ),
                    _ => Message::Text(json!({"type":"left"}).to_string()),
                }
            }
            _ = heartbeat.tick() => {
                if last_seen.elapsed() >= 3 * HEARTBEAT_INTERVAL { break; }
                Message::Ping(Vec::new())
            }
            incoming = socket.next() => {
                last_seen = Instant::now();
                if last_seen.duration_since(window_start) >= Duration::from_secs(1) {
                    window_start = last_seen;
                    received = 0;
                }
                received += 1;
                if received > MAX_VOICE_MESSAGES_PER_SECOND { break; }
                match incoming {
                    Some(Ok(Message::Text(text))) => match serde_json::from_str(&text) {
                        Ok(Command::Join { session }) if call.is_none() => {
                            call = Call::join(&location.borrow(), session);
                        }
                        Ok(Command::Leave) => call = None,
                        _ => {}
                    },
                    Some(Ok(Message::Binary(pcm))) => {
                        if let Some(active) = &call {
                            active.publish(pcm);
                        }
                    }
                    Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                    _ => break,
                }
                continue;
            }
            event = async {
                match &mut call {
                    Some(active) => active.next().await,
                    None => pending().await,
                }
            } => event,
        };
        if !send(socket, outgoing).await {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_play_page_origins_match() {
        assert!(valid_origin("https://example.test", "example.test"));
        assert!(valid_origin("http://localhost:5173", "localhost:5173"));
        for origin in [
            "null",
            "",
            "https://other.test",
            "https://example.test:8443",
        ] {
            assert!(!valid_origin(origin, "example.test"));
        }
    }

    #[tokio::test]
    async fn paired_voice_ticket_is_single_use_and_follows_the_game_socket() {
        let hub = Hub::new();
        let (token, tx) = hub.issue(Instant::now() + TICKET_TTL).await;
        let mut take = std::pin::pin!(hub.take(token));
        assert!(futures_util::poll!(&mut take).is_pending());
        tx.send_replace(Location::Lobby);
        let mut rx = take.await.unwrap();
        assert!(hub.take(token).await.is_none());
        tx.send_replace(Room::new(false).seat("ABCD2345", Uuid::new_v4()));
        rx.changed().await.unwrap();
        assert!(matches!(&*rx.borrow(), Location::Seated { code, .. } if code == "ABCD2345"));
        drop(tx);
        assert!(rx.changed().await.is_err());

        let (expired, tx) = hub.issue(Instant::now()).await;
        tx.send_replace(Location::Lobby);
        assert!(hub.take(expired).await.is_none());
    }

    fn session(seat: &Location) -> Uuid {
        let Location::Seated { session, .. } = seat else {
            panic!("missing seat")
        };
        *session
    }

    #[test]
    fn leaving_and_rejoining_the_same_room_requires_new_consent() {
        let room = Room::new(false);
        let player = Uuid::new_v4();
        let previous = room.seat("ABCD2345", player);
        let current = room.seat("ABCD2345", player);
        assert!(Call::join(&Location::Lobby, session(&previous)).is_none());
        assert!(Call::join(&current, session(&previous)).is_none());
        assert!(Call::join(&current, session(&current)).is_some());
    }

    #[tokio::test]
    async fn eight_speakers_reach_seven_peers_each_and_skip_stale_audio() {
        let room = Room::new(true);
        let mut calls: Vec<_> = (0..8)
            .map(|_| {
                let seat = room.seat("ABCD2345", Uuid::new_v4());
                Call::join(&seat, session(&seat)).unwrap()
            })
            .collect();
        for call in &mut calls {
            while call.events.as_mut().unwrap().try_recv().is_ok() {}
        }
        assert!(
            room.0
                .send(Event::Audio(
                    Uuid::new_v4(),
                    Instant::now() - MAX_AUDIO_AGE - Duration::from_millis(1),
                    vec![0; 36 + FRAME_BYTES].into(),
                ))
                .is_ok()
        );
        let ids: Vec<_> = calls.iter().map(|c| c.player.to_string()).collect();
        for i in 0..6 {
            for call in &calls {
                call.publish(vec![i; FRAME_BYTES]);
            }
        }
        for (own, call) in calls.iter_mut().enumerate() {
            for i in 0..6 {
                for (index, id) in ids.iter().enumerate() {
                    if index == own {
                        continue;
                    }
                    let Message::Binary(frame) =
                        timeout(SOCKET_TIMEOUT, call.next()).await.unwrap()
                    else {
                        panic!("unexpected voice event");
                    };
                    assert_eq!(&frame[..36], id.as_bytes());
                    assert_eq!(&frame[36..], &[i; FRAME_BYTES]);
                }
            }
            assert!(futures_util::poll!(std::pin::pin!(call.next())).is_pending());
        }
    }

    #[tokio::test]
    async fn audio_only_reaches_other_listeners_in_the_same_room() {
        let room = Room::new(false);
        let host_id = Uuid::new_v4();
        let join = |room: &Room, id| {
            let seat = room.seat("ABCD2345", id);
            Call::join(&seat, session(&seat)).unwrap()
        };
        let mut host = join(&room, host_id);
        let mut guest = join(&room, Uuid::new_v4());
        let mut outsider = join(&Room::new(false), Uuid::new_v4());
        for call in [&mut host, &mut guest, &mut outsider] {
            while call.events.as_mut().unwrap().try_recv().is_ok() {}
        }

        host.publish(vec![0; FRAME_BYTES - 1]);
        assert!(futures_util::poll!(std::pin::pin!(guest.next())).is_pending());
        host.publish(vec![42; FRAME_BYTES]);
        assert!(futures_util::poll!(std::pin::pin!(host.next())).is_pending());
        assert!(futures_util::poll!(std::pin::pin!(outsider.next())).is_pending());
        let Message::Binary(frame) = timeout(SOCKET_TIMEOUT, guest.next()).await.unwrap() else {
            panic!("missing audio")
        };
        assert_eq!(&frame[..36], host_id.to_string().as_bytes());
        assert_eq!(&frame[36..], &[42; FRAME_BYTES]);
        drop(host);
        let Message::Text(event) = timeout(SOCKET_TIMEOUT, guest.next()).await.unwrap() else {
            panic!("missing listener count")
        };
        assert_eq!(
            serde_json::from_str::<Value>(&event).unwrap(),
            json!({"type":"listeners","count":1})
        );
    }
}
