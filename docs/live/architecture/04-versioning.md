### 4.10 Versioning and compatibility (SWIRL-149)

Decided 2026-12-02. Built: the minimum-version check (rest-api, app,
plugin), the frozen old-client test and the ingest's gate on the peer's
build (SWIRL-327). Not built: an ingest that speaks two wire versions at
once (only v1 exists, so there is nothing to roll out yet).

Once the app is in a store, old builds stay in use for weeks. So phone,
plugin and server still change in one commit (§12), but they are not
deployed at the same moment, and the rules below replace "update all three
together".

**Three numbers.**

- **Wire version:** the clear header's version byte (`PROTOCOL_VERSION`,
  1) and the session's `protocol_version` (§4.2). It changes only for a
  change an older peer cannot cope with (see "Additive changes").
- **Build version:** `x.y.z`. The plugin and the crates use the repo's
  `[workspace.package] version` in `Cargo.toml`; the app uses its
  `versionName`. Clients send it on every rest-api call in the
  `User-Agent` product token: `streamwizard-live-android/x.y.z` or
  `streamwizard-obs-plugin/x.y.z`. The phone's `LINK_HELLO` also carries
  its sender crate version (the workspace version, not `versionName`);
  today the ingest only logs it.
- **Minimum build** per client kind, in rest-api: `LIVE_MIN_APP_VERSION`
  and `LIVE_PLUGIN_MIN_VERSION` (`x.y.z`; unset means no minimum). The iOS
  app gets its own product token and setting when it exists; until then
  it would count as 0.0.0 on the phone route.

**Where versions are checked.**

- **rest-api, on session create only** (`POST /api/live/sessions`,
  `POST /api/obs-plugin/sessions`). A build below the minimum gets
  `426 { error: "Update required", message, min_version }`. A missing or
  unreadable product token counts as 0.0.0. The app shows `message` where
  it shows every create failure (stream screen, session debug screen),
  with a local fallback text. The plugin writes "please update the plugin"
  to the OBS log, keeps its token and asks again every 60 s. Renew and end
  never check, so raising a minimum never cuts a running stream. A new
  session during a stream (the app's session switch) is a create and is
  refused: accepted, since a raise is rare and the message says why.
- **Ingest: the wire version only.** The header byte is checked on every
  datagram: another value is dropped as `malformed` before any lookup or
  crypto, and counts against the source's invalid-packet budget. The one
  exception is `0xFF`, reserved for the region ping echo (§4.4): an exact
  echo request is answered, anything else starting with `0xFF` is
  `malformed`. The
  session's `protocol_version` from the lookup is checked too. The ingest
  never refuses a build: the session endpoint is the one gate, because
  only its answer reaches a screen the streamer sees. (Choosing what to
  send by the peer's build is another matter; see "Additive changes".)
- **Clients:** the plugin drops a session whose `protocol_version` it does
  not speak. The app does not check it yet (it only shows it); it must
  before the first v2.

**Latency gate (SWIRL-374).** The phone's latency budget range grew from
0.8–5 s to 0.8–10 s. An older phone or ingest refuses a budget above 5 s
(§4.5), and an ingest refuses the whole session, so the ingests must not
see one before they run the new build. rest-api therefore caps a requested
`latency_ms` at `LIVE_MAX_LATENCY_MS` (default 5000). Older apps never send
`latency_ms`, so they keep getting `LIVE_LATENCY_MS` (2 s). Raise it to
10000 once every ingest runs the new build; the app's own build check
(`LIVE_MIN_APP_VERSION`) is not needed for it.

**Bumping the build version.** Bump the
numbers in the release commit, before the build goes to the store or into
the cloud OBS image: the app's `versionName` (and `versionCode`) for an
app release, `[workspace.package] version` in `Cargo.toml` for a plugin
release and for every app release whose Rust sender changed (that is the
`client_version` the ingest sees). A number is never reused, so every
released build has its own number and a later minimum can target it:
a build that ships without a bump cannot be refused separately later.

**How long older builds are served.**

- **App (store):** an ingest accepts every wire version that some build at
  or above `LIVE_MIN_APP_VERSION` speaks. The minimum moves past the last
  build of an old wire version no sooner than **60 days** after the first
  store release that speaks the new one. Reasons: store review, staged
  rollouts, phones with auto-update off, and a streamer on a trip should
  not be forced to update on the road. The 426 is the only forced-update
  path; Play's in-app update API is not used.
- **Plugin:** it runs only in our cloud OBS image, never on streamers'
  PCs, so it ships with our own rollout. An instance keeps its image until
  it restarts, and a long stream keeps it up. An ingest accepts the
  previous plugin wire version until no running instance has the old
  image, and for at least **7 days** after the image rollout. Then
  `LIVE_PLUGIN_MIN_VERSION` is raised, so a forgotten old image says
  "update the plugin" in its log instead of failing on the wire.
- **Ingest and rest-api** are ours and deploy first, so they are always
  the newest side. A client never has to detect an older server.

**Rolling out a wire format change (vN to vN+1), ingest first.**

1. An ingest release that speaks vN and vN+1: it reads the header byte of
   each datagram, a session speaks the version it was created for, and
   every answer uses the session's version. Deployed to every node first.
2. rest-api stores in the session the version the client speaks (a
   `protocol_version` field in the create body, default vN). Built with
   the first vN+1, not before.
3. App and plugin releases that speak vN+1.
4. After the window above, the minimum is raised past every build that
   speaks only vN.
5. An ingest release that drops vN.

No ingest drops vN while the minimum still lets in a build that speaks
only vN.

**Additive changes need no version bump** when an older peer that does not
know them still works:

- Unknown is dropped, never fatal: an unknown packet type fails the clear
  header decode (on the ingest: `malformed`, charged to the source's
  invalid-packet budget, which never limits a held session's own
  datagrams), and an authentic body that does not decode is dropped
  (`decode_errors`). The link and session go on. Bodies with a fixed
  layout reject trailing bytes (§4.4, decoding rules), so an old peer also
  drops a message that gained a field.
- So a new packet kind or a new trailing field goes only to a peer known
  to understand it: one that asked for the feature first, or one whose
  build is known to have it. Example, SWIRL-281: `FEEDBACK`'s
  `fec_parity_pct` is sent only once FEC was on, so a phone with FEC off
  gets the old layout. FEC is server-driven, so the ingest gates it on the
  phone's build (SWIRL-327, below): it turns FEC on only for a phone whose
  build has the field, and a phone that never had FEC on never gets it.
  Caveat: the field's minimum is 0.1.0, which is every build so far (the
  workspace version has been 0.1.0 since the first commit), so an APK
  from before SWIRL-281 also passes. That is safe only because no app is
  in a store yet.
- Example of "asked for it first", SWIRL-174 (B-frames of SRT senders
  on plugin connections): the plugin announces what it can take in its
  `SUBSCRIBE_SET` (an optional `caps` byte, bit 0 `CAP_PTS_OFFSET`), and
  the ingest writes a `DATA` `pts_offset` only on a connection whose
  applied set has that bit. The caps ride in the set because the set is
  resent until echoed and applied before any media of a slot, so the
  first frame already has the right form and no new resend rule is
  needed. An older plugin sends no caps and gets the v1 layout: B-frame
  video in decode order on decode-time stamps: nothing lost, it decodes,
  but it stutters (pictures shown on their decode times, §5.3 plugin
  connections), until its image is replaced. The field itself fails safe: it is flagged
  by bit 7 of `frame_type`, which an older decoder reads as an unknown
  frame type and drops, so even an ungated one is never misread as
  media. The other direction relies on the ingest deploying first: an
  ingest without SWIRL-174 rejects a set with caps (trailing byte), so a
  plugin with SWIRL-174 needs one with it. Plugin → ingest additions may
  rely on that order; ingest → client additions may not.
- **Gating on the build (SWIRL-327).** The ingest knows each peer's
  build and sends a gated addition only when that build is at least the
  addition's first build:
  - Phone: the `client_version` of the session's first `LINK_HELLO`. A
    later hello with another build is logged and the first is kept. The
    build sits with the session keys (`SessionLease`), so it survives an
    idle park and resume (SWIRL-128). Why a session always learns it: the
    hello that starts the lookup is dropped, but until its first answer
    the sender sends nothing but hellos (`State::Connecting`, every hello
    interval), so the first datagram a new session gets is a hello; an
    ingest restart refuses the old session (SWIRL-132) instead of making
    a new lease for it. `sessions_old_build` counts sessions whose first
    hello is below a gated minimum.
  - Plugin: `client_build` in the plugin session lookup (`"x.y.z"`,
    stored by rest-api at plugin session create, §11). Dev plugin
    sessions, which the ingest makes itself, count as the ingest's own
    build.
  - Unknown (no hello yet; `client_build` missing, null or not `x.y.z`)
    counts as 0.0.0, the oldest. An unreadable `client_build` never
    fails the lookup.
  - The table is `crates/ingest/src/features.rs`, one constant per
    addition, compared by major, minor, patch:
    `FEC_FEEDBACK_FIELD` (0.1.0, phone): below it the ingest never turns
    FEC on, so `FEEDBACK` keeps the v1 layout and the phone is never
    asked for parity. `FEED_STATE_OUTAGE` (0.1.0, plugin): below it
    `FEED_STATE` states 4..=6 (`Degraded`, `Down`, `Recovering`) go out
    as `Live` (1), what plugins saw before SWIRL-40.
    `LATENCY_FEEDBACK_FIELD` (0.1.1, phone, SWIRL-391): below it
    `FEEDBACK` never carries `latency_ms` (auto-grow's current delay), so
    a 0.1.0 build gets the layout it knows. The first entry with a
    bumped minimum: `sessions_old_build` counts 0.1.0 phones from here.
  - Caveat: both minimums are 0.1.0, which is every build so far: an
    APK from before SWIRL-281 and a plugin from before SWIRL-40 also say
    0.1.0. Safe only because no app is in a store and the plugin runs
    only in our cloud OBS image, which ships with the ingest.
  - A new ingest → client addition that an older build would drop or
    reject gets its own entry here. **The commit that adds it bumps
    `[workspace.package] version`** (and the app's `versionName` if the
    app changes), and the entry's minimum is that bumped version, never
    the old one: a minimum equal to builds already out separates
    nothing.
- New values in open number spaces are free: `CONTROL` commands (u16),
  `METADATA` kinds, and flag bits that decoders ignore (the clear header's
  flags byte, `FEEDBACK`'s other flag bits).
- A new enum value that an old decoder rejects (for example a new
  `FEED_STATE` state) breaks that message for old peers: gate it like a
  new field.
- Changing the meaning, size or order of an existing field needs a new
  wire version.
- JSON session answers: clients ignore unknown keys, and every key added
  later is optional in the client (`latency_ms`, `expires_in`, `region`).
  Removing or retyping a key needs the minimum raised first.

**Tests.**

- `crates/ingest/tests/old_client.rs`: frozen v1 datagrams of a 0.1.0
  build (bytes, never rebuilt from the current crate) against the current
  ingest. The session starts, the frame is released, and every answer is
  authentic for that build, of a v1 packet type and within the v1 body
  size for its type, read by a frozen copy of the v1 layout (so a new
  packet type, or a `FEEDBACK` with the FEC field to a client that never
  had FEC on, fails it); a version-2 datagram is dropped before any
  lookup. A change that breaks v1
  for builds already out fails here. Freeze the bytes of each new wire
  version next to them; remove v1's only in step 5.
- `crates/ingest/tests/fec_gate.rs` (SWIRL-327): a phone with 10 % loss
  and too little room for NACK, both cases for the same 6 s; announcing
  0.1.0 in `LINK_HELLO` it gets `FEEDBACK` with `fec_parity_pct`,
  announcing 0.0.1 it never does, and the session counts it in
  `sessions_old_build` (so the build was read, not just unknown). The
  same file checks `latency_ms` (SWIRL-391): 0.1.1 with auto-grow gets
  it and it follows a grow; 0.1.0, or auto-grow off, never.
- `crates/ingest/tests/plugin_lookup/build_gate.rs` (SWIRL-327): one
  phone with a 5 s outage, four plugins on its key. `client_build`
  `"0.1.0"` sees `Degraded`, `Down` and `Recovering`; `"0.0.1"`, missing
  and null see only `Live`. Lookup parsing of `client_build` (present,
  null, missing, garbage): `plugin_session_client_build` in
  `crates/ingest/src/session/tests/plugin_session.rs`.
- `crates/ingest/tests/srt_plugin/ffmpeg_sender.rs`
  `an_older_plugin_gets_b_frames_without_the_offset` (SWIRL-174): a
  plugin whose set has no caps gets no `pts_offset` from a B-frame SRT
  sender, nothing lost.
- rest-api `modules/live-sessions/client-version.test.ts` and the route
  tests: 426 below the minimum, renew and end unchecked. The app and
  plugin-auth tests cover the `User-Agent` they send and their handling of
  a 426.
