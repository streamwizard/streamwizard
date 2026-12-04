import { TwitchChannelPointsClient, TwitchChatClient } from "@repo/twitch-api";
import { minecraftBridge } from "./bridge";
import { createDevConsole } from "./dev-console";
import { createRedemptionHandler } from "./redemptions";
import { createRewardsService } from "./rewards";
import { createRiftChat } from "./rift-chat";
import { createRiftPause } from "./rift-pause";
import { packsStore } from "./packs-store";
import { createRotationService, loadLive } from "./rotation";
import { rewardsStore } from "./rewards-store";
import { twitchAvatarLookup } from "./viewer-avatar";
import { env } from "@/lib/env";
import { createClaudeCoenBrain } from "./coen/brain";
import { createCoenDirector } from "./coen/director";
import { coenDialect } from "./coen/hearing";
import { coenMemoryStore } from "./coen/memory-store";
import { createClaudeBrain } from "./wizard/brain";
import { createWizardDirector } from "./wizard/director";
import { createWizardHearing } from "./wizard/hearing";
import { wizardNotesStore } from "./wizard/notes-store";
import { createScribeRealtime } from "./wizard/stt";
import { createElevenLabsTts } from "./wizard/tts";
import { createElevenLabsLiveTts, liveTtsSupports } from "./wizard/tts-ws";
import { createVillagerChatDirector } from "./villagers/director";
import type { WizardTts } from "./wizard/tts";

// The live channel-point wiring: rewards mirrored to Twitch, and redemptions
// from the bot run through the bridge. Twitch calls go out with the
// broadcaster's own token (TWITCH_CLIENT_ID / TWITCH_CLIENT_SECRET refresh it);
// refund messages go out as the StreamWizard bot with the app token, new-pack
// announcements with the broadcaster's token (moderator:manage:announcements).

const twitch = (broadcasterId: string) => new TwitchChannelPointsClient(broadcasterId);
const log = (message: string) => console.log(message);
const chat = (broadcasterId: string) => new TwitchChatClient(broadcasterId);

export const minecraftRiftPause = createRiftPause({ bridge: minecraftBridge, store: rewardsStore, twitch, log });
export const minecraftRewards = createRewardsService({ store: rewardsStore, twitch, log, paused: minecraftRiftPause.paused, live: (serverId) => loadLive(packsStore, serverId) });
export const minecraftRotation = createRotationService({ packs: packsStore, rewards: minecraftRewards, rewardsStore, announcer: chat, now: Date.now, log });

export const minecraftRedemptions = createRedemptionHandler({ bridge: minecraftBridge, store: rewardsStore, twitch, chat, avatar: twitchAvatarLookup, log });

// The Wizard: Claude answers, ElevenLabs speaks. Each part is off without its key. His notes on players are in the database.
export const minecraftWizard = createWizardDirector({
  bridge: minecraftBridge,
  brain: env.ANTHROPIC_API_KEY ? createClaudeBrain({ apiKey: env.ANTHROPIC_API_KEY, model: env.WIZARD_MODEL, effort: env.WIZARD_EFFORT, log }) : null,
  tts: env.ELEVENLABS_API_KEY ? createElevenLabsTts({ apiKey: env.ELEVENLABS_API_KEY, voiceId: env.WIZARD_VOICE_ID, model: env.WIZARD_VOICE_MODEL }) : null,
  liveTts:
    env.ELEVENLABS_API_KEY && env.WIZARD_TTS_STREAM && liveTtsSupports(env.WIZARD_VOICE_MODEL)
      ? createElevenLabsLiveTts({ apiKey: env.ELEVENLABS_API_KEY, voiceId: env.WIZARD_VOICE_ID, model: env.WIZARD_VOICE_MODEL })
      : null,
  notes: wizardNotesStore,
  enabled: env.WIZARD_ENABLED,
  hourlyLimit: env.WIZARD_HOURLY_LIMIT,
  hears: Boolean(env.ELEVENLABS_API_KEY && env.WIZARD_STT_ENABLED),
  now: Date.now,
  log,
});

// His ears: players' microphones near him, as text (ElevenLabs realtime). Off without the key.
export const minecraftWizardHearing = createWizardHearing({
  bridge: minecraftBridge,
  stt: env.ELEVENLABS_API_KEY && env.WIZARD_STT_ENABLED ? createScribeRealtime({ apiKey: env.ELEVENLABS_API_KEY, model: env.WIZARD_STT_MODEL }) : null,
  hourlyLimit: env.WIZARD_STT_HOURLY_LIMIT,
  now: Date.now,
  log,
  report: (event) => minecraftWizard.report(event),
  speakingLine: (serverId, requestId) => minecraftWizard.speakingLine(serverId, requestId),
  interrupt: (serverId, requestId, by) => minecraftWizard.interrupt(serverId, requestId, by),
});

// AI Coen: the village NPC who is sure he is the real Coen. Claude writes his lines, the cloned Coen voice speaks them
// (Dutch); his memory of players is in the database, shared by every Coen of a server.
export const minecraftCoen = createCoenDirector({
  bridge: minecraftBridge,
  brain: env.ANTHROPIC_API_KEY ? createClaudeCoenBrain({ apiKey: env.ANTHROPIC_API_KEY, model: env.COEN_MODEL, effort: env.COEN_EFFORT, log }) : null,
  liveTts:
    env.ELEVENLABS_API_KEY && liveTtsSupports(env.COEN_VOICE_MODEL)
      ? createElevenLabsLiveTts({ apiKey: env.ELEVENLABS_API_KEY, voiceId: env.COEN_VOICE_ID, model: env.COEN_VOICE_MODEL, language: "nl" })
      : null,
  tts: env.ELEVENLABS_API_KEY ? createElevenLabsTts({ apiKey: env.ELEVENLABS_API_KEY, voiceId: env.COEN_VOICE_ID, model: env.COEN_VOICE_MODEL, language: "nl" }) : null,
  memory: coenMemoryStore,
  enabled: env.COEN_ENABLED,
  hourlyLimit: env.COEN_HOURLY_LIMIT,
  now: Date.now,
  log,
});

// His ears: the Wizard's hearing, in Dutch and with Coen's message names. He is never cut off by what is said (no
// interrupt): he finishes his short line and answers what was said meanwhile. His own voice in a microphone is dropped.
export const minecraftCoenHearing = createWizardHearing({
  bridge: minecraftBridge,
  stt: env.ELEVENLABS_API_KEY && env.WIZARD_STT_ENABLED ? createScribeRealtime({ apiKey: env.ELEVENLABS_API_KEY, model: env.WIZARD_STT_MODEL, language: "nl" }) : null,
  hourlyLimit: env.WIZARD_STT_HOURLY_LIMIT,
  now: Date.now,
  log,
  report: (event) => log(`[coen] ${event.stage === "heard_voice" ? "heard" : "voice dropped"} ${event.speaker}${event.message ? `: "${event.message}"` : ""}${event.detail ? ` (${event.detail})` : ""}`),
  speakingLine: (serverId, session) => minecraftCoen.speakingLine(serverId, session),
  dialect: coenDialect,
});

// Villager chat: villagers say lines from the Twitch chat of the streamers in their village, each chatter in their own
// voice from a small pool. One TTS per voice, made when first needed.
const villagerVoices = new Map<string, WizardTts>();
// Rift sky chat: a streamer's chat lines float in the sky of their rift while they are in it.
export const minecraftRiftChat = createRiftChat({ bridge: minecraftBridge, links: rewardsStore, enabled: env.RIFT_CHAT_ENABLED, now: Date.now, log });

export const minecraftVillagers = createVillagerChatDirector({
  bridge: minecraftBridge,
  links: rewardsStore,
  tts: env.ELEVENLABS_API_KEY
    ? (voiceId) => {
        let tts = villagerVoices.get(voiceId);
        if (!tts) {
          tts = createElevenLabsTts({ apiKey: env.ELEVENLABS_API_KEY!, voiceId, model: env.VILLAGER_VOICE_MODEL, language: env.VILLAGER_VOICE_LANGUAGE || null });
          villagerVoices.set(voiceId, tts);
        }
        return tts;
      }
    : null,
  voices: env.VILLAGER_VOICE_IDS,
  enabled: env.VILLAGER_CHAT_ENABLED,
  gapMs: env.VILLAGER_CHAT_GAP_MS,
  hourlyChars: env.VILLAGER_CHAT_HOURLY_CHARS,
  now: Date.now,
  log,
});

/** The browser test console (role=minecraft-dev). */
export const devConsole = createDevConsole(minecraftBridge, {
  rewards: minecraftRewards,
  redemptions: minecraftRedemptions,
  riftPause: minecraftRiftPause,
  rotation: minecraftRotation,
  wizard: minecraftWizard,
  villagers: minecraftVillagers,
});
