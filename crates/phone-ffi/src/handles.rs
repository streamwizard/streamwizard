//! Handles for objects owned by native code and referenced from Java as a
//! `long`.
//!
//! A handle is an id into a table, not a pointer: a stale or forged handle
//! (use after `nativeDestroy`, a double destroy, a frame racing a destroy
//! on another thread) finds nothing instead of touching freed memory.
//! Lookups clone an `Arc`, so an object stays alive until every call that
//! got it has returned.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, PoisonError};

pub struct Handles<T> {
    inner: Mutex<Table<T>>,
}

struct Table<T> {
    next: i64,
    map: BTreeMap<i64, Arc<T>>,
}

impl<T> Handles<T> {
    pub const fn new() -> Self {
        Self {
            inner: Mutex::new(Table {
                next: 1,
                map: BTreeMap::new(),
            }),
        }
    }

    fn table(&self) -> std::sync::MutexGuard<'_, Table<T>> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Stores `value` and returns its handle: positive, never reused, so 0
    /// can mean "no object" on the Java side.
    pub fn insert(&self, value: Arc<T>) -> i64 {
        let mut t = self.table();
        let h = t.next;
        t.next = t.next.checked_add(1).expect("handle space exhausted");
        t.map.insert(h, value);
        h
    }

    pub fn get(&self, handle: i64) -> Option<Arc<T>> {
        self.table().map.get(&handle).cloned()
    }

    pub fn remove(&self, handle: i64) -> Option<Arc<T>> {
        self.table().map.remove(&handle)
    }

    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.table().map.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lifecycle() {
        let h: Handles<u32> = Handles::new();
        let a = h.insert(Arc::new(1));
        let b = h.insert(Arc::new(2));
        assert!(a > 0 && b > a);
        assert_eq!(h.get(a).as_deref(), Some(&1));
        assert_eq!(h.get(0), None);
        assert_eq!(h.get(-1), None);
        assert_eq!(h.remove(a).as_deref(), Some(&1));
        assert_eq!(h.get(a), None, "stale handle");
        assert_eq!(h.remove(a), None, "double destroy is a no-op");
        let c = h.insert(Arc::new(3));
        assert!(c > b, "handles are never reused");
        assert_eq!(h.len(), 2);
    }

    #[test]
    fn a_looked_up_object_outlives_its_removal() {
        let h: Handles<String> = Handles::new();
        let id = h.insert(Arc::new("x".into()));
        let held = h.get(id).unwrap();
        assert!(h.remove(id).is_some());
        assert_eq!(*held, "x");
    }
}
