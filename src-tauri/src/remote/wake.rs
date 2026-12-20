//! Waking a machine from the phone and the office (efficiency plan W1).
//!
//! `POST /api/fleet/wake` with `{"id": …}`, from a paired device. The machine the
//! phone reached hands it to [`Fleet::wake`], which sends the packet from here when
//! this machine is on the sleeper's network, else asks one that is (F4.1). The answer
//! comes at once: the phone follows the machine's state in `/api/fleet`. Meanwhile
//! this machine watches for the woken one's link for [`WAKE_WAIT`], and pushes when
//! it's up. The office's route (`/office/api/fleet/wake`) is the same, behind its own
//! session.

use std::collections::HashSet;
use std::future::Future;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::AppHandle;

use super::server::{bearer, client_addr};
use super::{check_token, Access, RemoteState};
use crate::fleet::Fleet;

/// How long a woken machine has to come back (as Duck's `wake_machine` waits).
pub(super) const WAKE_WAIT: Duration = Duration::from_secs(90);
/// How often the watch looks for its link.
const WAKE_POLL: Duration = Duration::from_secs(2);

#[derive(Deserialize)]
struct WakeReq {
    id: String,
}

/// What a wake request gets, once its asker's access is known. `wake` sends the
/// packet: Ok says who sent it.
pub(super) async fn answer<F, Fut>(access: Access, body: &[u8], wake: F) -> (StatusCode, Value)
where
    F: FnOnce(String) -> Fut,
    Fut: Future<Output = Result<String, String>>,
{
    match access {
        Access::Granted(_) => {}
        Access::Pending => {
            return (StatusCode::FORBIDDEN, json!({ "error": "waiting for approval on the desktop", "pending": true }))
        }
        Access::Denied => return (StatusCode::UNAUTHORIZED, json!({ "error": "not paired" })),
    }
    let id = match serde_json::from_slice::<WakeReq>(body) {
        Ok(r) if !r.id.trim().is_empty() => r.id.trim().to_string(),
        _ => return (StatusCode::BAD_REQUEST, json!({ "error": "which machine?" })),
    };
    match wake(id).await {
        Ok(said) => (StatusCode::ACCEPTED, json!({ "said": said })),
        Err(e) => (StatusCode::CONFLICT, json!({ "error": e })),
    }
}

/// Wait for `up` to say yes, looking every `every`, for `wait` at most.
pub(super) async fn until_up(up: impl Fn() -> bool, wait: Duration, every: Duration) -> bool {
    let end = tokio::time::Instant::now() + wait;
    loop {
        if up() {
            return true;
        }
        if tokio::time::Instant::now() >= end {
            return false;
        }
        tokio::time::sleep(every).await;
    }
}

/// The machines being watched for now, so a second tap doesn't push twice.
static WATCHING: Mutex<Option<HashSet<String>>> = Mutex::new(None);

/// Wake machine `id` through this machine's fleet, and push when it comes up.
pub(super) async fn start(app: AppHandle, id: String) -> Result<String, String> {
    let fleet = crate::fleet::get(&app).ok_or("this machine isn’t in a fleet")?;
    let was_up = fleet.is_up(&id);
    let said = fleet.wake(&id).await?;
    if !was_up {
        watch(app, fleet, id);
    }
    Ok(said)
}

fn watch(app: AppHandle, fleet: Arc<Fleet>, id: String) {
    if !WATCHING.lock().unwrap().get_or_insert_with(HashSet::new).insert(id.clone()) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let up = until_up(|| fleet.is_up(&id), WAKE_WAIT, WAKE_POLL).await;
        if let Some(set) = WATCHING.lock().unwrap().as_mut() {
            set.remove(&id);
        }
        if up {
            let name = fleet.name_of(&id).unwrap_or_else(|| id.clone());
            super::push::send_all(
                &app,
                json!({ "title": format!("{name} is on"), "body": "It came up after the wake.", "tag": format!("wake-{id}") }),
            );
        }
    });
}

/// `POST /api/fleet/wake`: paired devices only.
pub(super) async fn api_wake(
    State(state): State<Arc<RemoteState>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let access = check_token(&state, bearer(&headers).as_deref(), &client_addr(peer, &headers));
    let app = state.app.clone();
    let (status, v) = answer(access, &body, |id| start(app, id)).await;
    (status, Json(v)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn run<T>(f: impl Future<Output = T>) -> T {
        tokio::runtime::Builder::new_current_thread().enable_time().build().unwrap().block_on(f)
    }

    /// An unpaired device, or one still waiting, is refused before anything is sent.
    #[test]
    fn an_unpaired_device_is_refused() {
        let sent = AtomicUsize::new(0);
        let wake = |_: String| {
            sent.fetch_add(1, Ordering::SeqCst);
            async { Ok("sent".to_string()) }
        };
        let body = br#"{"id":"desk"}"#;
        assert_eq!(run(answer(Access::Denied, body, wake)).0, StatusCode::UNAUTHORIZED);
        assert_eq!(run(answer(Access::Pending, body, wake)).0, StatusCode::FORBIDDEN);
        assert_eq!(sent.load(Ordering::SeqCst), 0);
        // A paired one is heard, and told who sent it.
        let (status, v) = run(answer(Access::Granted("phone".into()), body, wake));
        assert_eq!((status, v["said"].as_str()), (StatusCode::ACCEPTED, Some("sent")));
        assert_eq!(sent.load(Ordering::SeqCst), 1);
    }

    /// No machine named, or a wake that couldn't be sent, says why.
    #[test]
    fn says_why_nothing_went() {
        let granted = || Access::Granted("phone".into());
        let never = |_: String| async { panic!("nothing to wake") };
        assert_eq!(run(answer(granted(), br#"{"id":" "}"#, never)).0, StatusCode::BAD_REQUEST);
        assert_eq!(run(answer(granted(), b"nope", never)).0, StatusCode::BAD_REQUEST);
        let off = |id: String| async move { Err(format!("no machine on {id}’s network is on to wake it")) };
        let (status, v) = run(answer(granted(), br#"{"id":"desk"}"#, off));
        assert_eq!(status, StatusCode::CONFLICT);
        assert!(v["error"].as_str().unwrap().contains("desk’s network"));
    }

    /// The watch gives up after its wait, and stops as soon as the machine is up.
    #[test]
    fn the_watch_times_out() {
        let wait = Duration::from_millis(60);
        let every = Duration::from_millis(10);
        let started = std::time::Instant::now();
        assert!(!run(until_up(|| false, wait, every)));
        assert!(started.elapsed() >= wait);
        let looks = AtomicUsize::new(0);
        assert!(run(until_up(|| looks.fetch_add(1, Ordering::SeqCst) >= 2, wait, every)));
        assert_eq!(looks.load(Ordering::SeqCst), 3);
    }
}
