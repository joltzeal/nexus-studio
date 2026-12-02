//! Live WebSocket broadcast hub (`/live`) pushing real-time permission and data change notifications.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tokio::sync::{Notify, RwLock, broadcast};

/// Maximum concurrent live WebSocket connections per member; opening past this evicts the oldest.
pub const MAX_SOCKETS: usize = 8;

/// Push events sent down `/live`.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Event {
    /// Member's grants or visible scope set changed; client should refetch `GET /permission`.
    GrantsChanged { epoch: u64 },
    /// Member was deactivated or deleted; client must close leased team resources immediately.
    Revoked,
    /// Admin rotated this member's token; old token is now `token_replaced`.
    TokenReplaced,
    /// Something visible to this member in the shared `team` space changed.
    TeamChanged {
        seq: u64,
        namespace: String,
        collection: String,
        id: String,
        op: &'static str,
    },
    /// Something in this member's `/me` personal sync space changed.
    PersonalChanged {
        seq: u64,
        namespace: String,
        collection: String,
        id: String,
        op: &'static str,
    },
}

type Seats = HashMap<String, VecDeque<(u64, Arc<Notify>)>>;

#[derive(Clone, Default)]
pub struct Hub {
    inner: Arc<RwLock<HashMap<String, broadcast::Sender<Event>>>>,
    seats: Arc<Mutex<Seats>>,
    next_seat: Arc<AtomicU64>,
}

pub struct Seat {
    hub: Hub,
    member_id: String,
    id: u64,
    pub closed: Arc<Notify>,
}

impl Drop for Seat {
    fn drop(&mut self) {
        let mut seats = self.hub.seats.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(line) = seats.get_mut(&self.member_id) {
            line.retain(|(id, _)| *id != self.id);
            if line.is_empty() {
                seats.remove(&self.member_id);
            }
        }
    }
}

impl Hub {
    pub fn new() -> Self {
        Hub::default()
    }

    pub async fn subscribe(&self, member_id: &str) -> broadcast::Receiver<Event> {
        let mut g = self.inner.write().await;
        let tx = g
            .entry(member_id.to_string())
            .or_insert_with(|| broadcast::channel(64).0);
        tx.subscribe()
    }

    pub fn seat(&self, member_id: &str, max: usize) -> Seat {
        let id = self.next_seat.fetch_add(1, Ordering::Relaxed);
        let closed = Arc::new(Notify::new());
        let mut seats = self.seats.lock().unwrap_or_else(|e| e.into_inner());
        let line = seats.entry(member_id.to_string()).or_default();
        line.push_back((id, closed.clone()));
        while line.len() > max {
            if let Some((_, oldest)) = line.pop_front() {
                oldest.notify_one();
            }
        }
        Seat {
            hub: self.clone(),
            member_id: member_id.into(),
            id,
            closed,
        }
    }

    pub async fn send_to(&self, member_id: &str, event: Event) {
        let drop_it = {
            let g = self.inner.read().await;
            match g.get(member_id) {
                None => false,
                Some(tx) => tx.send(event).is_err(),
            }
        };
        if drop_it {
            self.inner.write().await.remove(member_id);
        }
    }

    pub async fn listeners(&self) -> Vec<String> {
        self.inner
            .read()
            .await
            .iter()
            .filter(|(_, tx)| tx.receiver_count() > 0)
            .map(|(id, _)| id.clone())
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn personal_and_team_events_route_to_intended_member_only() {
        let hub = Hub::new();
        let mut a = hub.subscribe("m-a").await;
        let mut b = hub.subscribe("m-b").await;
        let ev = Event::PersonalChanged {
            seq: 12,
            namespace: "plugin:studio.account-pool".into(),
            collection: "accounts".into(),
            id: "acc-1".into(),
            op: "upsert",
        };
        hub.send_to("m-a", ev.clone()).await;
        assert_eq!(a.recv().await.unwrap(), ev);
        assert!(b.try_recv().is_err());
    }

    #[tokio::test]
    async fn seat_limit_evicts_oldest_socket() {
        let hub = Hub::new();
        let s1 = hub.seat("m-a", 2);
        let _s2 = hub.seat("m-a", 2);
        let _s3 = hub.seat("m-a", 2);
        tokio::time::timeout(std::time::Duration::from_secs(1), s1.closed.notified())
            .await
            .unwrap();
    }
}
