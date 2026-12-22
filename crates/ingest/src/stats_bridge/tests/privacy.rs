//! The privacy poster (SWIRL-441) against a mock rest-api.

use super::*;

const PRIVACY: &str =
    "/api/ingest-nodes/sessions/0d3f8a2e-0000-4000-8000-000000000139/privacy-scene";
const SCENE: [u8; 16] = [0xAB; 16];
const SCENE_TEXT: &str = "abababab-abab-abab-abab-abababababab";

async fn answer(mock: &MockServer, status: u16, times: Option<u64>) {
    let m = Mock::given(method("POST"))
        .and(path(PRIVACY))
        .respond_with(ResponseTemplate::new(status));
    match times {
        Some(n) => m.up_to_n_times(n).mount(mock).await,
        None => m.mount(mock).await,
    }
}

async fn wait(secs: u64, mut f: impl AsyncFnMut() -> bool) -> bool {
    let end = Instant::now() + Duration::from_secs(secs);
    while Instant::now() < end {
        if f().await {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    false
}

fn scene_of(r: &Request) -> String {
    let body: serde_json::Value = serde_json::from_slice(&r.body).unwrap();
    body["scene_uuid"].as_str().unwrap().to_owned()
}

/// A command before the open waits for the id; posted once, and a new
/// report after a gap does not post it again.
#[tokio::test]
async fn waits_for_the_open_posts_once_and_not_again_after_a_gap() {
    let mock = MockServer::start().await;
    mount(&mock, ok_open()).await;
    answer(&mock, 200, None).await;
    let b = bridge(&mock, |_| {});
    let p = b.privacy();
    p.set(Some(SCENE));
    let r = b.start(req(), None, Some(p.ids()));
    assert!(wait(10, async || b.stats().snapshot().privacy_sent == 1).await);
    r.end(None, None);
    let r = b.start(req(), None, Some(p.ids()));
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let posts = calls(&mock, PRIVACY).await;
    assert_eq!(posts.len(), 1);
    assert_eq!(scene_of(&posts[0]), SCENE_TEXT);
    r.end(None, None);
    assert!(b.drain(Duration::from_secs(10)).await);
}

/// 503s are retried (1 s, 2 s) after the report and the session are gone.
#[tokio::test]
async fn retried_after_503_after_the_session_ended() {
    let mock = MockServer::start().await;
    mount(&mock, ok_open()).await;
    answer(&mock, 503, Some(2)).await;
    answer(&mock, 200, None).await;
    let b = bridge(&mock, |_| {});
    let p = b.privacy();
    let r = b.start(req(), None, Some(p.ids()));
    p.set(Some(SCENE));
    assert!(wait(10, async || calls(&mock, PRIVACY).await.len() == 1).await);
    // The phone went offline: the report ends, then the session.
    r.end(None, Some(SessionEndReason::Idle));
    drop(p);
    let t = Instant::now();
    assert!(wait(15, async || b.stats().snapshot().privacy_sent == 1).await);
    assert!(
        t.elapsed() >= Duration::from_millis(2500),
        "{:?}",
        t.elapsed()
    );
    assert_eq!(calls(&mock, PRIVACY).await.len(), 3);
    assert_eq!(b.stats().snapshot().privacy_failed, 0);
}

/// An off cancels a pending retry; a 4xx is final; neither holds up the
/// drain.
#[tokio::test]
async fn off_cancels_and_4xx_is_final() {
    let mock = MockServer::start().await;
    mount(&mock, ok_open()).await;
    answer(&mock, 503, None).await;
    let b = bridge(&mock, |_| {});
    let p = b.privacy();
    let r = b.start(req(), None, Some(p.ids()));
    p.set(Some(SCENE));
    assert!(wait(10, async || calls(&mock, PRIVACY).await.len() == 1).await);
    p.set(None);
    tokio::time::sleep(Duration::from_millis(2500)).await;
    assert_eq!(
        calls(&mock, PRIVACY).await.len(),
        1,
        "no retry after the off"
    );

    let mock = MockServer::start().await;
    mount(&mock, ok_open()).await;
    answer(&mock, 404, None).await;
    let b2 = bridge(&mock, |_| {});
    let p = b2.privacy();
    let r2 = b2.start(req(), None, Some(p.ids()));
    p.set(Some(SCENE));
    assert!(wait(10, async || b2.stats().snapshot().privacy_failed == 1).await);
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert_eq!(calls(&mock, PRIVACY).await.len(), 1);

    // A retry still pending (a new on against the 503s): the drain is not
    // held up by it.
    let p = b.privacy();
    p.set(Some(SCENE));
    r.end(None, None);
    r2.end(None, None);
    let t = Instant::now();
    assert!(b.drain(Duration::from_secs(10)).await);
    assert!(b2.drain(Duration::from_secs(10)).await);
    // Not the pending retry's 30 s (generous for a busy machine).
    assert!(t.elapsed() < Duration::from_secs(25), "{:?}", t.elapsed());
}

/// Arrival times of the privacy posts; answers 200.
#[derive(Clone, Default)]
struct Arrivals(Arc<Mutex<Vec<Instant>>>);

impl wiremock::Respond for Arrivals {
    fn respond(&self, _: &Request) -> ResponseTemplate {
        lock(&self.0).push(Instant::now());
        ResponseTemplate::new(200)
    }
}

/// Posts start at least 1 s apart; the newest command goes next.
#[tokio::test]
async fn spacing_and_newest_wins() {
    let mock = MockServer::start().await;
    mount(&mock, ok_open()).await;
    let arrivals = Arrivals::default();
    Mock::given(method("POST"))
        .and(path(PRIVACY))
        .respond_with(arrivals.clone())
        .mount(&mock)
        .await;
    let b = bridge(&mock, |_| {});
    let p = b.privacy();
    let r = b.start(req(), None, Some(p.ids()));
    p.set(Some(SCENE));
    assert!(wait(10, async || calls(&mock, PRIVACY).await.len() == 1).await);
    p.set(Some([1; 16]));
    p.set(Some([2; 16]));
    assert!(wait(10, async || calls(&mock, PRIVACY).await.len() == 2).await);
    // At the mock, so a slow machine only makes the gap look larger
    // (minus the first post's own delay; generous).
    let at = lock(&arrivals.0).clone();
    assert!(
        at[1] - at[0] >= Duration::from_millis(800),
        "{:?}",
        at[1] - at[0]
    );
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let posts = calls(&mock, PRIVACY).await;
    assert_eq!(posts.len(), 2);
    assert_eq!(scene_of(&posts[1]), "02020202-0202-0202-0202-020202020202");
    assert_eq!(b.stats().snapshot().privacy_sent, 2);
    r.end(None, None);
}
