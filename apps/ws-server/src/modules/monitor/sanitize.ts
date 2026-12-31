const PII_STRING_KEYS = new Set([
  "user_name",
  "user_login",
  "broadcaster_user_name",
  "broadcaster_user_login",
  "moderator_user_name",
  "moderator_user_login",
  "from_broadcaster_user_name",
  "from_broadcaster_user_login",
  "to_broadcaster_user_name",
  "to_broadcaster_user_login",
  "creator_name",
  "chatter_user_name",
  "chatter_user_login",
  "broadcaster_name",
  "broadcaster_login",
  "from_user_name",
  "from_user_login",
  "gifter_user_name",
  "gifter_user_login",
  "guest_user_name",
  "guest_user_login",
  "host_broadcaster_user_name",
  "host_broadcaster_user_login",
  "owner_broadcaster_user_name",
  "owner_broadcaster_user_login",
  "parent_user_name",
  "parent_user_login",
  "recipient_user_name",
  "recipient_user_login",
  "requester_user_name",
  "requester_user_login",
  "source_broadcaster_user_name",
  "source_broadcaster_user_login",
  "target_user_name",
  "target_user_login",
  "thread_user_name",
  "thread_user_login",
  "to_user_name",
  "to_user_login",
  // workflow.overlay: whose channel the clip is from
  "broadcasterName",
  // streamwizard.viewer_state
  "viewerName",
  // queue.turn, and who plays in a viewer queue
  "names",
  "mentions",
  "gameNames",
  "playing",
  "next",
]);

const GEO_KEYS = new Set([
  "latitude",
  "longitude",
  "altitude",
]);

const REDACT_KEYS = new Set([
  "message",
  "text",
  "notice_message",
  "system_message",
  "parent_message_body",
  "message_body",
  "moderator_message",
  "resolution_text",
  "email",
  "input",
  "user_input",
  // command.used: the words of `text` one by one
  "firstWord",
  "secondWord",
  "afterSecondWord",
  // workflow.overlay: a filled in text, like `text`
  "caption",
]);

const SECRET_KEYS = new Set([
  "token",
  "secret",
  "password",
  "authorization",
  // workflow.overlay: a signed address, which works for anyone who has it
  "downloadUrl",
]);

function maskName(name: string): string {
  if (!name || name.length === 0) return "***";
  return name[0] + "***";
}

const maskNames = (value: unknown): unknown =>
  typeof value === "string" ? maskName(value) : Array.isArray(value) ? value.map(maskNames) : sanitizePayload(value);

/**
 * The keys that are personal only in some objects, by the company they keep:
 * - `login` next to it makes `name` a person's (the workflow events' user,
 *   from and gifter), and so does `platform` (command.used). An emote or a
 *   product has a `name` and neither of those.
 * - `args` or `firstWord` is what a viewer typed after a chat command, so
 *   `command` beside it is theirs too. In workflow.overlay `command` is ours
 *   ("play_clip").
 * - `reason` beside a user is what a moderator wrote about them. The auto
 *   switcher has reasons of its own.
 * - `error` of a workflow run can repeat what a viewer typed.
 */
function personalKeys(object: Record<string, unknown>): { names: readonly string[]; typed: readonly string[] } {
  return {
    names: "login" in object || "platform" in object ? ["login", "name"] : [],
    typed: [
      ...("args" in object || "firstWord" in object ? ["args", "command"] : []),
      ...("user_name" in object ? ["reason"] : []),
      ...("runId" in object && object.error !== null ? ["error"] : []),
    ],
  };
}

/** A Discord member: `name` is a person's here, and a role's in `roles`. */
function maskMember(member: object): unknown {
  const shown = sanitizePayload(member) as Record<string, unknown>;
  return "name" in shown ? { ...shown, name: maskNames(shown.name) } : shown;
}

export function sanitizePayload(payload: unknown): unknown {
  if (payload === null || payload === undefined) return payload;
  if (typeof payload !== "object") return payload;

  if (Array.isArray(payload)) {
    return payload.map(sanitizePayload);
  }

  const result: Record<string, unknown> = {};
  const { names, typed } = personalKeys(payload as Record<string, unknown>);

  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (SECRET_KEYS.has(key)) continue;

    if (GEO_KEYS.has(key)) {
      result[key] = "[redacted]";
    } else if (REDACT_KEYS.has(key) || typed.includes(key)) {
      result[key] = "[redacted]";
    } else if (PII_STRING_KEYS.has(key) || names.includes(key)) {
      result[key] = maskNames(value);
    } else if (key === "member" && typeof value === "object" && value !== null) {
      result[key] = maskMember(value);
    } else if (typeof value === "object" && value !== null) {
      result[key] = sanitizePayload(value);
    } else {
      result[key] = value;
    }
  }

  return result;
}
