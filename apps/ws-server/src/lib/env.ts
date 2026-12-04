import { z } from "zod"
import { serviceJwksJsonSchema } from "@repo/service-token/jwks"

const schema = z.object({
  NODE_ENV: z.enum(["development", "staging", "production"]).default("development"),
  // Read by @repo/sentry (and @repo/posthog/server) as the environment name,
  // before NODE_ENV. Usually unset on the Bun services.
  APP_ENV: z.string().optional(),
  PORT: z.coerce.number().default(8000),

  // Supabase
  SUPABASE_URL: z.string().url(),
  SUPABASE_SECRET_KEY: z.string().min(1),
  TOKEN_ENCRYPTION_KEY: z.string().min(1),

  // Per-service public keys (@repo/service-token): { keys: [{ ...jwk, kid, svc }] },
  // parsed and checked here (public Ed25519 keys of known services only).
  // Gates the /internal/* routes and the role=bot, consumer, ingest-node and
  // monitor upgrades, each by the calling service's SERVICE_POLICY. Not secret.
  WS_SERVICE_JWKS: serviceJwksJsonSchema.optional(),

  // role=minecraft: { "<server id>": "<hex SHA-256 of that server's key>" }.
  // Only hashes, never the keys; the mod sends its key as a bearer token.
  // Unset: the role answers 404.
  MINECRAFT_SERVER_KEYS: z
    .string()
    .transform((raw, ctx) => {
      try {
        return JSON.parse(raw) as unknown;
      } catch {
        ctx.addIssue({ code: "custom", message: "MINECRAFT_SERVER_KEYS must be JSON" });
        return z.NEVER;
      }
    })
    .pipe(z.record(z.string().regex(/^[a-z0-9-]{1,32}$/), z.string().regex(/^[0-9a-f]{64}$/)))
    .optional(),

  // role=minecraft-dev: a browser test console that watches one Minecraft
  // server's frames and sends it triggers, authenticated with that server's
  // key in ?token=. Off unless "true", and never on when NODE_ENV=production.
  MINECRAFT_DEV_CONSOLE: z.stringbool().default(false),

  // Minecraft channel-point rewards call Helix with the streamer's token
  // (@repo/twitch-api reads these to refresh it). Without them reward sync
  // and settling redemptions fail; everything else runs.
  TWITCH_CLIENT_ID: z.string().min(1).optional(),
  TWITCH_CLIENT_SECRET: z.string().min(1).optional(),

  // The Wizard (modules/minecraft/wizard): Claude writes his answers, ElevenLabs speaks them. Without the Anthropic
  // key he can't answer (the redeem is refunded); without the ElevenLabs key he answers in chat only.
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  ELEVENLABS_API_KEY: z.string().min(1).optional(),
  /** Off: every ElevenLabs use stops (the Wizard's, Coen's and the villagers' voices, his hearing), as if there were no key. Saves credits while testing. */
  ELEVENLABS_ENABLED: z.stringbool().default(true),
  WIZARD_ENABLED: z.stringbool().default(true),
  WIZARD_MODEL: z.string().min(1).default("claude-sonnet-5-5"),
  /** How hard the brain works on an answer. Measured 2026-11-13: medium is as fast as low here (thinking is off either way). */
  WIZARD_EFFORT: z.enum(["low", "medium", "high"]).default("low"),
  /** ElevenLabs voice. Default: "Grimblewood Thornwhisker" from the voice library (a high, raspy, comic grump). */
  WIZARD_VOICE_ID: z.string().min(1).default("ouL9IsyrSnUkCmfnD02u"),
  /** ElevenLabs model for his voice; it must be a real-time one. eleven_flash_v2_5 for the lowest latency (user's choice 2026-11-14); eleven_v4_turbo is more expressive. */
  WIZARD_VOICE_MODEL: z.string().min(1).default("eleven_flash_v2_5"),
  /** Brain calls (answers and chat replies) per Minecraft server per hour; past it he declines. A spend cap. */
  WIZARD_HOURLY_LIMIT: z.coerce.number().int().min(0).default(120),
  /** His voice starts while his answer is still being written (ElevenLabs WebSocket; flash/multilingual models only). */
  WIZARD_TTS_STREAM: z.stringbool().default(true),
  /** He hears players' Simple Voice Chat microphones (ElevenLabs realtime speech-to-text, needs ELEVENLABS_API_KEY). */
  WIZARD_STT_ENABLED: z.stringbool().default(true),
  /**
   * ElevenLabs realtime speech-to-text model. scribe_v3_live (same price as v2): measured 2026-11-14, its first partial
   * text came 430 ms into speech, v2 realtime's only after 2.1 s, and talking over him is noticed from the partials.
   */
  WIZARD_STT_MODEL: z.string().min(1).default("scribe_v3_live"),
  /** Spoken lines transcribed per Minecraft server per hour; past it he stops hearing voices (chat still works). */
  WIZARD_STT_HOURLY_LIMIT: z.coerce.number().int().min(0).default(300),

  // AI Coen (modules/minecraft/coen): the village NPC who is sure he is the real Coen. Same keys as the Wizard:
  // without the Anthropic key he only has his canned lines; without the ElevenLabs key he talks in chat only.
  COEN_ENABLED: z.stringbool().default(true),
  COEN_MODEL: z.string().min(1).default("claude-sonnet-5-5"),
  COEN_EFFORT: z.enum(["low", "medium", "high"]).default("low"),
  /** ElevenLabs voice: the cloned "Coen" voice. */
  COEN_VOICE_ID: z.string().min(1).default("Eq4yF9K3bnJfaIhqfT5V"),
  /** Must be one the live voice speaks (flash, turbo or multilingual v2): he talks Dutch. eleven_multilingual_v2 sounds fuller but starts later. */
  COEN_VOICE_MODEL: z.string().min(1).default("eleven_flash_v2_5"),
  /** Brain calls (his lines and his notes) per Minecraft server per hour; past it he falls back to his canned lines. */
  COEN_HOURLY_LIMIT: z.coerce.number().int().min(0).default(400),

  // Rift sky chat (modules/minecraft/rift-chat): a streamer's Twitch chat floats above their island while they are in
  // their rift.
  RIFT_CHAT_ENABLED: z.stringbool().default(true),

  // Villager chat (modules/minecraft/villagers): vanilla villagers say lines from the Twitch chat of the streamers
  // standing in their village. Needs ELEVENLABS_API_KEY for the voice (without it the line only shows over their head).
  VILLAGER_CHAT_ENABLED: z.stringbool().default(true),
  /**
   * The voice pool, comma separated: each chatter always gets the same one. Default (2026-11-15): Peasant Villager,
   * Mister Gruff, Grumpy Greta, Alfwyn, Grampa Werthers, Dolly, Elowen (ElevenLabs voice library).
   */
  VILLAGER_VOICE_IDS: z
    .string()
    .default("chcMmmtY1cmQh2ye1oXi,mSOmKHC6GZcZbSTGlqHO,lJsTszeSyrYhIQNECkbn,o7bn7T3k6h58H9hn9j3y,MKlLqCItoCkvdhrxgtLv,nyQ6Ftl3gFwx4EgtQvN1,3bMMFnv44fDwVPsFtKwZ")
    .transform((ids) => ids.split(",").map((id) => id.trim()).filter(Boolean)),
  VILLAGER_VOICE_MODEL: z.string().min(1).default("eleven_flash_v2_5"),
  /**
   * Language the villagers speak every line in (ISO 639-1). Dutch (user's choice 2026-11-15): clean Dutch, English lines
   * get a Dutch accent. Empty: none is sent and the model guesses per line (short lines are often guessed wrong).
   */
  VILLAGER_VOICE_LANGUAGE: z.string().default("nl"),
  /** Least time between the starts of two lines in one village. */
  VILLAGER_CHAT_GAP_MS: z.coerce.number().int().min(1000).default(8000),
  /** Characters voiced per Minecraft server per hour; past it villagers stay quiet. A spend cap. */
  VILLAGER_CHAT_HOURLY_CHARS: z.coerce.number().int().min(0).default(5000),

  // InfluxDB (@repo/metrics). Metrics are off unless all three are set.
  INFLUXDB_URL: z.string().url().optional(),
  INFLUXDB_TOKEN: z.string().min(1).optional(),
  INFLUXDB_ORG: z.string().min(1).optional(),

  // Sentry
  SENTRY_DSN: z.string().url().optional(),
  SENTRY_RELEASE: z.string().optional(),
})

const parsed = schema.parse(process.env)

/** With ElevenLabs switched off, its key is left out, so everything that needs it stays off. */
export const env = parsed.ELEVENLABS_ENABLED ? parsed : { ...parsed, ELEVENLABS_API_KEY: undefined }
