//! Per-pane output flow control between the terminal UI and the shell reader loops.
//!
//! xterm.js parses output more slowly than a fast link can deliver it (for example
//! `cat` of a large log over a LAN). Without backpressure the UI write queue grows
//! without bound and xterm silently discards data once it passes about 50 MB. The UI
//! therefore pauses a pane when its unparsed backlog crosses a high watermark and
//! resumes it below a low watermark. While paused, the reader loop stops pulling from
//! its transport, so the remote program blocks on its own output instead of flooding
//! the UI (the same behaviour a native terminal gets from a full PTY). A read already in
//! flight when the pause arrives still completes, so at most one more chunk gets through.
//!
//! A pause never lasts longer than [`MAX_PAUSE`]. SSH panes share one connection, and
//! russh's session loop waits while any channel's buffer is full, so a pane the UI fails
//! to resume (a lost event, a torn-down webview) must not freeze the other panes, SFTP
//! or keepalives on that connection. The UI renews the pause while its backlog stays
//! high, so the timeout only matters when the UI has gone quiet.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::sync::watch;

/// Longest time a reader stays paused without hearing from the UI again.
pub const MAX_PAUSE: Duration = Duration::from_millis(1500);

struct Entry {
    generation: u64,
    tx: Arc<watch::Sender<bool>>,
}

fn registry() -> &'static Mutex<HashMap<String, Entry>> {
    static REGISTRY: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(HashMap::new()))
}

static NEXT_GENERATION: AtomicU64 = AtomicU64::new(1);

/// Reader-side handle for one pane. Dropping it unregisters the pane.
pub struct PaneFlow {
    pane_id: String,
    generation: u64,
    tx: Arc<watch::Sender<bool>>,
    rx: watch::Receiver<bool>,
}

impl PaneFlow {
    /// Registers a reader for `pane_id`, replacing any earlier reader with the same id
    /// (a reconnect reuses the pane id while the old reader is still winding down).
    pub fn register(pane_id: &str) -> Self {
        let (tx, rx) = watch::channel(false);
        let tx = Arc::new(tx);
        let generation = NEXT_GENERATION.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut guard) = registry().lock() {
            guard.insert(
                pane_id.to_string(),
                Entry {
                    generation,
                    tx: tx.clone(),
                },
            );
        }
        Self {
            pane_id: pane_id.to_string(),
            generation,
            tx,
            rx,
        }
    }

    /// True while the UI has asked this pane to stop delivering output.
    pub fn is_paused(&self) -> bool {
        *self.rx.borrow()
    }

    /// Waits until the UI resumes the pane. After [`MAX_PAUSE`] without a resume or
    /// renewal (`set_paused(id, true)`), the pane is resumed here so a silent UI can
    /// never stall the transport for good.
    pub async fn wait_resumed(&mut self) {
        loop {
            if !*self.rx.borrow_and_update() {
                return;
            }
            match tokio::time::timeout(MAX_PAUSE, self.rx.changed()).await {
                Ok(Ok(())) => {
                    // Either resumed (false -> loop exits) or renewed (true -> resets MAX_PAUSE).
                    continue;
                }
                Ok(Err(_)) => return,
                Err(_) => {
                    self.tx.send_replace(false);
                    return;
                }
            }
        }
    }
}

impl Drop for PaneFlow {
    fn drop(&mut self) {
        if let Ok(mut guard) = registry().lock() {
            // Leave a newer reader for the same pane id in place.
            if guard
                .get(&self.pane_id)
                .is_some_and(|entry| entry.generation == self.generation)
            {
                guard.remove(&self.pane_id);
            }
        }
    }
}

/// Pauses or resumes output for a pane. Returns false when no reader is registered
/// (the pane is closed, or it belongs to a runtime without flow control).
pub fn set_paused(pane_id: &str, paused: bool) -> bool {
    let Ok(guard) = registry().lock() else {
        return false;
    };
    match guard.get(pane_id) {
        Some(entry) => {
            entry.tx.send_replace(paused);
            true
        }
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn pause_and_resume_reach_the_registered_reader() {
        let mut flow = PaneFlow::register("flow-test-pane-a");
        assert!(!flow.is_paused());
        assert!(set_paused("flow-test-pane-a", true));
        assert!(flow.is_paused());

        let resumer = tokio::spawn(async {
            tokio::time::sleep(Duration::from_millis(20)).await;
            set_paused("flow-test-pane-a", false)
        });
        flow.wait_resumed().await;
        assert!(resumer.await.unwrap());
        assert!(!flow.is_paused());
    }

    #[tokio::test]
    async fn a_silent_ui_cannot_keep_a_pane_paused() {
        let mut flow = PaneFlow::register("flow-test-pane-b");
        assert!(set_paused("flow-test-pane-b", true));
        let started = std::time::Instant::now();
        flow.wait_resumed().await; // nobody resumes: the reader frees itself
        assert!(started.elapsed() >= MAX_PAUSE);
        assert!(!flow.is_paused());
    }

    #[test]
    fn an_old_reader_does_not_unregister_its_replacement() {
        let old = PaneFlow::register("flow-test-pane-c");
        let new = PaneFlow::register("flow-test-pane-c");
        drop(old);
        assert!(set_paused("flow-test-pane-c", true));
        assert!(new.is_paused());
        drop(new);
        assert!(!set_paused("flow-test-pane-c", true));
    }

    #[tokio::test]
    async fn renewal_extends_pause_past_single_max_pause() {
        let mut flow = PaneFlow::register("flow-test-pane-d");
        assert!(set_paused("flow-test-pane-d", true));
        let started = std::time::Instant::now();
        let driver = tokio::spawn(async {
            // Renew at 900ms (before 1500ms MAX_PAUSE), then resume at 1750ms (past 1500ms).
            tokio::time::sleep(Duration::from_millis(900)).await;
            assert!(set_paused("flow-test-pane-d", true));
            tokio::time::sleep(Duration::from_millis(850)).await;
            assert!(set_paused("flow-test-pane-d", false));
        });
        flow.wait_resumed().await;
        driver.await.unwrap();
        assert!(started.elapsed() >= Duration::from_millis(1700));
        assert!(!flow.is_paused());
    }
}
