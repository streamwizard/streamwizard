use super::*;

// ----- total cap -----

/// Disk use of the output directory against the total cap, shared by the
/// writers of all sessions. See the module docs.
#[derive(Debug)]
pub struct DiskBudget {
    pub(super) root: PathBuf,
    pub(super) max_total: u64,
    /// Delete old recordings to stay under `max_total` (`SWL_RECORD_CLEANUP`).
    pub(super) cleanup: bool,
    /// Bytes in the output directory outside the recordings being written:
    /// scanned at start and whenever the cap looks reached, minus what
    /// clean-up deletes. Changed only under the `active` lock.
    pub(super) finished: AtomicU64,
    /// Bytes of the recordings being written, their writers' buffers
    /// included.
    pub(super) writing: AtomicU64,
    /// Recording directories this process is writing. The lock also
    /// serialises clean-up with the creation of a recording directory.
    pub(super) active: Mutex<BTreeSet<PathBuf>>,
}

impl DiskBudget {
    /// Scans `root` (regular files, symlinks not followed). A missing
    /// directory counts as empty. `cleanup` lets [`make_room`](Self::make_room)
    /// delete old recordings; without it nothing is ever deleted. Blocking.
    pub fn open(root: &Path, max_total: u64, cleanup: bool) -> Self {
        Self {
            root: root.to_owned(),
            max_total,
            cleanup,
            finished: AtomicU64::new(tree_size(root, 0, &BTreeSet::new())),
            writing: AtomicU64::new(0),
            active: Mutex::new(BTreeSet::new()),
        }
    }

    pub fn used(&self) -> u64 {
        self.finished.load(Ordering::Relaxed) + self.writing.load(Ordering::Relaxed)
    }

    pub fn max_total(&self) -> u64 {
        self.max_total
    }

    pub fn cleanup(&self) -> bool {
        self.cleanup
    }

    pub(super) fn lock(&self) -> std::sync::MutexGuard<'_, BTreeSet<PathBuf>> {
        self.active.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// `n` more bytes were written to a recording.
    pub(super) fn add(&self, n: u64) {
        self.writing.fetch_add(n, Ordering::Relaxed);
    }

    /// The recording in `dir` is closed, with `bytes` written.
    pub(super) fn close(&self, dir: &Path, bytes: u64) {
        let mut active = self.lock();
        active.remove(dir);
        self.finished.fetch_add(bytes, Ordering::Relaxed);
        self.writing.fetch_sub(bytes, Ordering::Relaxed);
    }

    /// Whether `need` more bytes fit under the total cap. If not, the
    /// output directory is scanned again (recordings deleted by hand free
    /// their part), then the oldest finished recordings are deleted if
    /// clean-up is on. Without clean-up nothing is deleted. Blocking.
    pub fn make_room(&self, need: u64) -> bool {
        if self.used().saturating_add(need) <= self.max_total {
            return true;
        }
        let active = self.lock();
        self.finished
            .store(tree_size(&self.root, 0, &active), Ordering::Relaxed);
        if self.used().saturating_add(need) <= self.max_total {
            return true;
        }
        if !self.cleanup {
            return false;
        }
        let low = self.max_total - self.max_total / 10;
        for dir in candidates(&self.root, &active) {
            if self.used().saturating_add(need) <= low {
                break;
            }
            match self.remove_recording(&dir) {
                Ok(Some(freed)) => {
                    info!(dir = %dir.display(), mib = freed / MIB, "old recording deleted to stay under SWL_RECORD_MAX_TOTAL_MIB");
                }
                Ok(None) => {}
                Err(e) => {
                    warn!(dir = %dir.display(), error = %e, "old recording could not be deleted");
                }
            }
        }
        self.used().saturating_add(need) <= self.max_total
    }

    /// Deletes one recording directory if it holds only recording files;
    /// the bytes it freed. `Ok(None)`: something else is in it; nothing was
    /// deleted. Every deleted file counts as free at once, also when a
    /// later one fails. The caller holds the `active` lock.
    pub(super) fn remove_recording(&self, dir: &Path) -> io::Result<Option<u64>> {
        let mut files = Vec::new();
        for e in fs::read_dir(dir)? {
            let e = e?;
            let t = e.file_type()?;
            let name = e.file_name();
            if !t.is_file() || !name.to_str().is_some_and(is_recording_file) {
                debug!(dir = %dir.display(), "not only recording files in it; not deleted");
                return Ok(None);
            }
            files.push((e.path(), e.metadata()?.len()));
        }
        let mut freed = 0;
        for (path, len) in files {
            fs::remove_file(&path)?;
            let _ = self
                .finished
                .try_update(Ordering::Relaxed, Ordering::Relaxed, |u| {
                    Some(u.saturating_sub(len))
                });
            freed += len;
        }
        fs::remove_dir(dir)?;
        Ok(Some(freed))
    }
}

pub(super) const MIB: u64 = 1024 * 1024;

/// Sum of the regular files under `dir`, symlinks not followed, without
/// the directories in `skip`.
fn tree_size(dir: &Path, depth: u32, skip: &BTreeSet<PathBuf>) -> u64 {
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut sum = 0;
    for e in entries.flatten() {
        // `DirEntry::file_type` and `metadata` do not follow symlinks.
        let Ok(t) = e.file_type() else { continue };
        if t.is_file() {
            sum += e.metadata().map_or(0, |m| m.len());
        } else if t.is_dir() && depth < 8 && !skip.contains(&e.path()) {
            sum += tree_size(&e.path(), depth + 1, skip);
        }
    }
    sum
}

/// `<16 lowercase hex>-<YYYYMMDDTHHMMSSZ>[-<n>]`: the start time and the
/// suffix, for sorting oldest first.
pub(super) fn recording_dir_key(name: &str) -> Option<(&str, u32)> {
    let (id, rest) = name.split_once('-')?;
    if id.len() != 16 || !id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return None;
    }
    let (ts, suffix) = match rest.split_once('-') {
        Some((ts, n)) => (ts, Some(n)),
        None => (rest, None),
    };
    let b = ts.as_bytes();
    let digits = |r: std::ops::Range<usize>| b[r].iter().all(u8::is_ascii_digit);
    if b.len() != 16 || !digits(0..8) || b[8] != b'T' || !digits(9..15) || b[15] != b'Z' {
        return None;
    }
    let n = match suffix {
        None => 0,
        Some(n) if !n.is_empty() && n.len() <= 4 && n.bytes().all(|c| c.is_ascii_digit()) => {
            n.parse().ok()?
        }
        Some(_) => return None,
    };
    Some((ts, n))
}

/// `feed<N>.h264`, `feed<N>.hevc` or `feed<N>.aac`.
pub(super) fn is_recording_file(name: &str) -> bool {
    let Some(rest) = name.strip_prefix("feed") else {
        return false;
    };
    let Some((n, ext)) = rest.split_once('.') else {
        return false;
    };
    !n.is_empty()
        && n.len() <= 3
        && n.bytes().all(|c| c.is_ascii_digit())
        && matches!(ext, "h264" | "hevc" | "aac")
}

/// Recording directories in `root` that clean-up may delete, oldest first.
fn candidates(root: &Path, active: &BTreeSet<PathBuf>) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut found: Vec<((String, u32), PathBuf)> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            let (ts, n) = recording_dir_key(&name)?;
            let key = (ts.to_owned(), n);
            let path = e.path();
            (!active.contains(&path)).then_some((key, path))
        })
        .collect();
    found.sort();
    found.into_iter().map(|(_, p)| p).collect()
}
