use super::*;

/// The owner of a looked-up connection (SWIRL-459).
pub(super) struct Owner {
    pub(super) user_id: String,
    pub(super) instance_id: String,
    pub(super) created_at: OffsetDateTime,
    /// Ended by a newer session of its instance; its task has not returned
    /// yet.
    pub(super) superseded: bool,
}

impl Dispatch {
    /// The per-tenant rules for a found session (module docs): a newer
    /// session of an instance replaces the held one, an older one is
    /// refused for good, and a user gets at most
    /// `max_plugin_conns_per_user` connections. Whether it may connect.
    pub(super) fn admit(&mut self, id: SessionId, s: &PluginSession, now: Instant) -> bool {
        let held = self
            .owners
            .iter()
            .find(|(_, o)| !o.superseded && o.instance_id == s.instance_id)
            .map(|(&old, o)| (old, o.created_at));
        if let Some((old, created_at)) = held {
            if s.created_at <= created_at {
                // rest-api keeps one open session per instance, and the
                // held one is newer: this one cannot be valid again, so it
                // is spent (no lookup every negative_ttl).
                inc(&self.stats.plugin_lookups_refused);
                self.lookups.spend(id.get(), now, Some(&s.user_id));
                warn!(
                    plugin = %id,
                    instance_id = %s.instance_id,
                    user_id = %s.user_id,
                    "plugin session refused: its instance has a newer session connected"
                );
                return false;
            }
            self.supersede(old, now);
        }
        let conns = self
            .owners
            .values()
            .filter(|o| !o.superseded && o.user_id == s.user_id)
            .count();
        if conns >= self.config.max_plugin_conns_per_user {
            inc(&self.stats.plugin_lookups_refused);
            self.lookups
                .negative(id.get(), now + self.config.negative_ttl);
            warn!(
                plugin = %id,
                instance_id = %s.instance_id,
                user_id = %s.user_id,
                conns,
                "plugin session refused: max_plugin_conns_per_user reached"
            );
            return false;
        }
        true
    }

    /// Ends the connection `old` for a newer session of its instance: its
    /// queue is dropped (the task ends, reaped as revoked) and its id is
    /// spent now, so its datagrams get no lookup meanwhile.
    fn supersede(&mut self, old: u64, now: Instant) {
        self.table.remove(&old);
        if let Some(o) = self.owners.get_mut(&old) {
            o.superseded = true;
            self.lookups.spend(old, now, Some(&o.user_id));
            info!(
                plugin = %format_args!("{old:016x}"),
                instance_id = %o.instance_id,
                user_id = %o.user_id,
                "plugin connection replaced by a newer session of its instance; connection ends"
            );
        }
    }
}
