import type { WizardAction, WizardActionResult } from "@repo/schemas/minecraft/wizard";

// Fair play. The server is a survival world shared by streamers, who earn
// everything in it themselves: whatever the Wizard hands one of them is an
// edge over the others. So what the brain decided passes through here before
// it goes to the mod, and only a small set of things gets through: words,
// sounds and the sky, a little plain food, short mild effects, a few harmless
// creatures, a sting. Everything else is refused, and the brain hears why in
// its next turn. The prompt (brain.ts) lists the same limits from the same
// constants, so he rarely tries; this is what makes it true whatever a player
// talks him into. The mod's own guard (who may be harmed) still runs after.

/** Food he may give: prepared, nothing that can be planted, no golden food. */
export const FAIR_FOOD = [
  "bread", "apple", "baked_potato", "cooked_beef", "cooked_porkchop", "cooked_chicken", "cooked_mutton", "cooked_cod",
  "cooked_salmon", "cooked_rabbit", "cookie", "pumpkin_pie", "mushroom_stew", "beetroot_soup", "rabbit_stew",
  "dried_kelp", "cake",
] as const;
/** Pieces of food in one give, and in one visit. */
export const FOOD_PER_GIFT = 8;
export const FOOD_PER_VISIT = 16;

/**
 * The starter kit (the user's choice, 2026-11-14): early-game tools, one of each per visit, and the basic materials
 * of a first day: wood, stone, coal, torches. Never iron or better, never armour or anything enchanted.
 */
export const BASIC_TOOLS = [
  "wooden_pickaxe", "wooden_axe", "wooden_shovel", "wooden_sword", "wooden_hoe",
  "stone_pickaxe", "stone_axe", "stone_shovel", "stone_sword", "stone_hoe",
] as const;
export const BASIC_MATERIALS = [
  "coal", "charcoal", "torch", "stick", "cobblestone", "crafting_table", "furnace",
  "oak_log", "spruce_log", "birch_log", "oak_planks", "spruce_planks", "birch_planks",
] as const;
/** Pieces of basic material in one give, and in one visit; tools he gives this visit, at most. */
export const BASICS_PER_GIFT = 16;
export const BASICS_PER_VISIT = 32;
export const TOOLS_PER_VISIT = 3;
/** Furnaces and crafting tables he sets down in one visit. */
export const PLACES_PER_VISIT = 2;

/** Effects that help, with the longest he may give each (seconds). None of them wins a fight or mines faster. */
export const HELPFUL_EFFECTS: Record<string, number> = {
  speed: 60, jump_boost: 60, slow_falling: 60, night_vision: 120, water_breathing: 60, fire_resistance: 60, glowing: 60,
  invisibility: 60, regeneration: 15, instant_health: 1, saturation: 3,
};
/** Effects that annoy, with the longest he may give each (seconds). None of them can kill. */
export const PRANK_EFFECTS: Record<string, number> = {
  slowness: 30, blindness: 15, nausea: 15, levitation: 8, darkness: 15, weakness: 30, hunger: 30, mining_fatigue: 30, poison: 10,
};
const EFFECTS: Record<string, number> = { ...HELPFUL_EFFECTS, ...PRANK_EFFECTS };

/** Creatures he may summon: nothing that can be farmed, tamed, ridden or traded with, and nothing that breaks blocks. */
export const FAIR_SUMMONS = ["bat", "chicken", "frog", "zombie", "skeleton", "spider", "silverfish"] as const;
/** Most a `damage` command may do: two hearts. */
export const MAX_DAMAGE = 4;
/** Longest an attack lasts (seconds). */
export const MAX_ATTACK_SECONDS = 5;
/** Longest a blast at the monsters lasts (seconds). */
export const MAX_BLAST_SECONDS = 20;
/** The server's own stream events (mod_action): how far he may turn them up. */
export const MAX_MOB_SPAWN = 3;
export const MAX_DISASTER_LEVEL = 3;
export const MAX_WINDSTORM_SECONDS = 15;
/** A windstorm's reach (blocks; the mod's smallest), so it stays on the one it is aimed at. */
const WINDSTORM_RADIUS = 5;
const CELEBRATION_INTENSITIES = ["low", "normal", "high"];

/** Words on screen and in chat. */
const TEXT_COMMANDS = new Set(["say", "tellraw", "title", "msg", "tell", "w", "me"]);
/** Sounds, sparks and the sky. */
const SKY_COMMANDS = new Set(["playsound", "stopsound", "particle", "weather", "time"]);

const PLAYER = /^[A-Za-z0-9_]{1,16}$/;
const COORDINATE = /^[~^]?-?\d*\.?\d*$/;
const WHOLE = /^\d+$/;

type Verdict = { ok: true; food?: number; basics?: number; tool?: string } | { ok: false; why: string };
const OK: Verdict = { ok: true };
const no = (why: string): Verdict => ({ ok: false, why });

/** `minecraft:Bread` → `bread`. */
const id = (token: string | undefined) => (token ?? "").toLowerCase().replace(/^minecraft:/, "");
const coordinates = (tokens: string[]) => tokens.length === 3 && tokens.every((t) => t.length > 0 && COORDINATE.test(t));
/** A player by name, the nearest player, or himself. */
const who = (token: string | undefined) => token !== undefined && (PLAYER.test(token) || token === "@p" || token === "@s");
const side = (token: string | undefined) => token === "eyes" || token === "feet";

/**
 * What may stand between `execute` and `run`: only things that say where the command happens. No `as` (he acts as
 * himself), no `if` / `unless` / `store`, no selectors that match many entities.
 */
function placesOnly(tokens: string[]): boolean {
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i];
    if (t === "at" && who(tokens[i + 1])) i += 2;
    else if (t === "positioned" && tokens[i + 1] === "as" && who(tokens[i + 2])) i += 3;
    else if (t === "positioned" && coordinates(tokens.slice(i + 1, i + 4))) i += 4;
    else if (t === "rotated" && tokens[i + 1] === "as" && who(tokens[i + 2])) i += 3;
    else if (t === "facing" && tokens[i + 1] === "entity" && who(tokens[i + 2]) && side(tokens[i + 3])) i += 4;
    else if (t === "anchored" && side(tokens[i + 1])) i += 2;
    else return false;
  }
  return true;
}

/** Whether one vanilla command (no slash) is fair; `food` is how many pieces it gives. */
export function checkCommand(command: string, depth = 0, anyGift = false): Verdict {
  const tokens = command.trim().split(/\s+/);
  const root = id(tokens[0]);
  if (TEXT_COMMANDS.has(root) || SKY_COMMANDS.has(root)) return OK;
  switch (root) {
    case "execute": {
      const run = tokens.indexOf("run");
      if (depth >= 2 || run < 0 || !placesOnly(tokens.slice(1, run))) {
        return no("execute may only say where it happens: execute at <player> run ..., or positioned <x> <y> <z> run ...");
      }
      return checkCommand(tokens.slice(run + 1).join(" "), depth + 1, anyGift);
    }
    case "give": {
      const [, target, item, count = "1", ...rest] = tokens;
      if (!target || !PLAYER.test(target)) return no("name the one player you give to");
      const what = item ? id(item) : "";
      if (!item || rest.length || !WHOLE.test(count) || Number(count) < 1) return no("give takes a player, an item and a count");
      // Test mode: anything, as many as asked (no tally: there is no allowance to spend)
      if (anyGift) return OK;
      if ((FAIR_FOOD as readonly string[]).includes(what)) {
        if (Number(count) > FOOD_PER_GIFT) return no(`at most ${FOOD_PER_GIFT} pieces of food at a time`);
        return { ok: true, food: Number(count) };
      }
      if ((BASIC_TOOLS as readonly string[]).includes(what)) {
        if (Number(count) !== 1) return no("one tool at a time");
        return { ok: true, tool: what };
      }
      if ((BASIC_MATERIALS as readonly string[]).includes(what)) {
        if (Number(count) > BASICS_PER_GIFT) return no(`at most ${BASICS_PER_GIFT} of it at a time`);
        return { ok: true, basics: Number(count) };
      }
      return no(`you only ever give plain food (${FAIR_FOOD.join(", ")}) and a starter kit (wooden and stone tools, ${BASIC_MATERIALS.join(", ")}): never iron or better, armour, enchanted things or valuables`);
    }
    case "effect": {
      // One named player, like give and damage: no selectors that reach everyone (effect give @a speed ...)
      if (tokens[1] === "clear") {
        const [, , clearTarget, clearEffect, ...extra] = tokens;
        if (!clearTarget || !PLAYER.test(clearTarget)) return no("name the one player whose effects you clear");
        if (extra.length || (clearEffect !== undefined && EFFECTS[id(clearEffect)] === undefined)) {
          return no(`effect clear takes a player and, if you like, one of: ${Object.keys(EFFECTS).join(", ")}`);
        }
        return OK;
      }
      const [, , target, effect, seconds = "30", amplifier = "0", hide, ...rest] = tokens;
      if (tokens[1] === "give" && (!target || !PLAYER.test(target))) return no("name the one player you give an effect to");
      const longest = EFFECTS[id(effect)];
      if (tokens[1] !== "give" || !target || longest === undefined) {
        return no(`only these effects: ${Object.keys(EFFECTS).join(", ")}; nothing that makes someone stronger, tougher or a faster miner`);
      }
      if (!WHOLE.test(seconds) || Number(seconds) < 1 || Number(seconds) > longest) return no(`${id(effect)} lasts ${longest} seconds at most: give the seconds`);
      if (amplifier !== "0" && amplifier !== "1") return no("effect strength 0 or 1 only");
      if (rest.length || (hide !== undefined && hide !== "true" && hide !== "false")) return no("effect give takes a player, an effect, seconds and a strength");
      return OK;
    }
    case "summon": {
      const [, creature, ...position] = tokens;
      if (!(FAIR_SUMMONS as readonly string[]).includes(id(creature))) {
        return no(`you only summon: ${FAIR_SUMMONS.join(", ")}; nothing that can be farmed, tamed, ridden, traded with, or that breaks blocks`);
      }
      if (position.length && !coordinates(position)) return no("summon takes a creature and a position: no extra data");
      return OK;
    }
    case "damage": {
      const [, target, amount, type, ...rest] = tokens;
      if (!target || !PLAYER.test(target) || rest.length || (type !== undefined && !/^[a-z_:]+$/.test(type))) return no("damage takes a player and an amount");
      if (!amount || !/^\d+(\.\d+)?$/.test(amount) || Number(amount) > MAX_DAMAGE) return no(`a sting of ${MAX_DAMAGE} (two hearts) at most`);
      return OK;
    }
    default:
      return no(`/${root || "?"} is beyond what you may do on this server, to keep it fair between the streamers`);
  }
}

type ModAction = Extract<WizardAction, { type: "mod_action" }>;
type ModVerdict = { ok: true; action: ModAction } | { ok: false; why: string };

const whole = (value: unknown, fallback: number, min: number, max: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
const text = (value: unknown, max: number) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined);

/**
 * A stream event (mod_action) the way he may use it: only the settings he is allowed, turned down to fair limits.
 * Anything else he put in the metadata is dropped, so a player can't talk him into a 50-wither "mob spawn" or a
 * level 10 supernova. The mod's guard still decides who it may land on.
 */
export function checkModAction(action: ModAction): ModVerdict {
  const meta = action.metadata ?? {};
  const bare: ModAction = { type: "mod_action", action: action.action, target: action.target };
  switch (action.action) {
    case "event.loot_crate":
      return { ok: false, why: "loot crates are not yours to hand out: they would give one streamer an edge" };
    case "event.random_mob_spawn": {
      const list = Array.isArray(meta.mob_list) && meta.mob_list.length ? meta.mob_list.map((m) => id(String(m))) : ["zombie"];
      const unfair = list.find((m) => !(FAIR_SUMMONS as readonly string[]).includes(m));
      if (unfair) return { ok: false, why: `mob spawn only brings ${FAIR_SUMMONS.join(", ")}, never ${unfair.slice(0, 32)}` };
      return { ok: true, action: { ...bare, metadata: { mob_list: [...new Set(list)], amount: whole(meta.amount, 1, 1, MAX_MOB_SPAWN) } } };
    }
    case "event.celebration": {
      const intensity = typeof meta.intensity === "string" ? meta.intensity.toLowerCase() : "normal";
      const metadata: Record<string, string> = { intensity: CELEBRATION_INTENSITIES.includes(intensity) ? intensity : "high" };
      for (const key of ["title", "subtitle", "message"] as const) {
        const value = text(meta[key], 64);
        if (value) metadata[key] = value;
      }
      return { ok: true, action: { ...bare, metadata } };
    }
    case "disaster.supernova":
      return { ok: true, action: { ...bare, metadata: { level: whole(meta.level, 1, 1, MAX_DISASTER_LEVEL) } } };
    case "disaster.windstorm":
      return {
        ok: true,
        action: {
          ...bare,
          metadata: { level: whole(meta.level, 1, 1, MAX_DISASTER_LEVEL), duration: whole(meta.duration, 10, 1, MAX_WINDSTORM_SECONDS), radius: WINDSTORM_RADIUS },
        },
      };
    default:
      // Scares and the launch take no settings from him
      return { ok: true, action: bare };
  }
}

export interface FairPlay {
  /** Pieces of food he may still give this visit. */
  foodLeft: number;
  /** Pieces of basic material he may still give this visit (BASICS_PER_VISIT when not given). */
  basicsLeft?: number;
  /** Tools he gave this visit already (each at most once, TOOLS_PER_VISIT in all). */
  toolsGiven?: ReadonlySet<string>;
  /** Furnaces and crafting tables he may still set down this visit (PLACES_PER_VISIT when not given). */
  placesLeft?: number;
  /** His temper has built far enough for a real attack (see the director). */
  mayStrike: boolean;
  /** Who "requester" means this line (lower case): guard and blast default to them. */
  requester?: string;
  /** Players (lower case) he is angry or furious with: he won't help them. */
  angryAt?: ReadonlySet<string>;
  /** He is in the Hollow (a rift): there he only talks and shows off (the mod refuses the rest too). */
  inHollow?: boolean;
  /** Test mode (/sw testmode): he may give anything and set down as much as he likes, and never attacks. */
  test?: boolean;
}

/** What he may still do in the Hollow: harmless show, walking about, leaving. */
export const HOLLOW_ACTIONS: ReadonlySet<WizardAction["type"]> = new Set(["showoff", "move", "leave"]);

/** The actions that go to the mod, why the others were refused (for the brain), and the food given. */
export function fairActions(
  actions: WizardAction[],
  play: FairPlay,
): { actions: WizardAction[]; refused: WizardActionResult[]; food: number; basics: number; tools: string[]; places: number } {
  const kept: WizardAction[] = [];
  const refused: WizardActionResult[] = [];
  let food = 0;
  let basics = 0;
  let places = 0;
  const tools: string[] = [];
  const basicsLeft = play.basicsLeft ?? BASICS_PER_VISIT;
  const placesLeft = play.placesLeft ?? PLACES_PER_VISIT;
  const toolsGiven = play.toolsGiven ?? new Set<string>();
  let attacked = false;
  let blasted = false;
  let showedOff = false;
  const refuse = (type: string, why: string) => refused.push({ type, ok: false, message: `refused: ${why}`.slice(0, 512) });
  for (const action of actions) {
    if (play.inHollow && !HOLLOW_ACTIONS.has(action.type)) {
      refuse(action.type, "not in the Hollow: here you only talk and show off");
      continue;
    }
    switch (action.type) {
      case "command": {
        const verdict = checkCommand(action.command, 0, play.test === true);
        if (!verdict.ok) refuse("command", `/${action.command.slice(0, 80)}: ${verdict.why}`);
        else if (verdict.food && food + verdict.food > play.foodLeft) refuse("command", "you have given enough food this visit; you are no kitchen");
        else if (verdict.basics && basics + verdict.basics > basicsLeft) refuse("command", "you have handed out enough materials this visit; you are no shop");
        else if (verdict.tool && (toolsGiven.has(verdict.tool) || tools.includes(verdict.tool))) refuse("command", `you gave them a ${verdict.tool} already this visit`);
        else if (verdict.tool && toolsGiven.size + tools.length >= TOOLS_PER_VISIT) refuse("command", `${TOOLS_PER_VISIT} tools in a visit is plenty; you are no blacksmith`);
        else {
          food += verdict.food ?? 0;
          basics += verdict.basics ?? 0;
          if (verdict.tool) tools.push(verdict.tool);
          kept.push(action);
        }
        break;
      }
      case "place":
        if (!play.test && places >= placesLeft) refuse("place", "you have set down enough furniture this visit");
        else {
          places++;
          kept.push(action);
        }
        break;
      case "mod_action": {
        const verdict = checkModAction(action);
        if (!verdict.ok) refuse("mod_action", `${action.action}: ${verdict.why}`);
        else kept.push(verdict.action);
        break;
      }
      case "attack":
        if (play.test) refuse("attack", "test mode: no fights; stay calm and do what is asked");
        else if (!play.mayStrike) refuse("attack", "your staff will not strike yet: only when you are furious at someone you were already angry at and warned in an earlier line");
        else if (attacked) refuse("attack", "one attack per line is plenty");
        else {
          attacked = true;
          kept.push({ ...action, seconds: Math.min(action.seconds ?? MAX_ATTACK_SECONDS, MAX_ATTACK_SECONDS) });
        }
        break;
      case "guard":
      case "blast": {
        // Help is his own choice, but not for someone he is angry with: that makes no sense
        const helped = (action.type === "guard" && action.player ? action.player : play.requester)?.toLowerCase();
        if (helped && play.angryAt?.has(helped)) {
          refuse(action.type, `you are far too angry with ${helped} to lift a finger for them`);
          break;
        }
        if (action.type === "guard") {
          kept.push(action);
          break;
        }
        if (blasted) refuse("blast", "one blast per line is plenty");
        else {
          blasted = true;
          kept.push({ ...action, seconds: Math.min(action.seconds ?? MAX_BLAST_SECONDS, MAX_BLAST_SECONDS) });
        }
        break;
      }
      case "ride":
        // Only the requester can be given a ride (the mod puts whoever asked this line on)
        if (action.mode === "give_ride" && !play.requester) refuse("ride", "only a player in the game who asks you can ride");
        else kept.push(action);
        break;
      case "showoff":
        // Harmless (the mod aims it away from every player), but one show per line
        if (showedOff) refuse("showoff", "one show per line; let them savour it");
        else {
          showedOff = true;
          kept.push(action);
        }
        break;
      default:
        kept.push(action);
    }
  }
  return { actions: kept, refused, food, basics, tools, places };
}
