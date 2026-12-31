import type { Worker } from "bullmq";

/**
 * The places for steps that all engine processes have together, and who waits
 * for one (`places.ts`), kept in Redis so every process sees the same.
 *
 * The jobs themselves are BullMQ's: a waiting job is a delayed one there, and
 * what is noted here only says whom to call next. Engines and places are noted
 * for a short time and renewed, so what a crashed process had is free again by
 * itself.
 */
export type PlaceTable = {
  /** How many steps all engines can run at once. */
  total: number;
  /** For each place that is taken, the streamer who has it. */
  taken: string[];
  /** The streamers who have steps waiting, first the one who was called the longest ago. */
  waiting: string[];
};

export type SharedPlaces = {
  /** Takes a place and says how it looks with that one taken. `kept`: the place was already kept for this job, by `call`. */
  take(userId: string, jobId: string): Promise<PlaceTable & { kept: boolean }>;
  leave(userId: string, jobId: string): Promise<PlaceTable>;
  /** Gives the place back and puts the job in its streamer's line, oldest first. */
  setAside(userId: string, jobId: string, since: number): Promise<PlaceTable>;
  /**
   * Takes the oldest job out of a streamer's line and keeps a place for it.
   * No job when the line is empty, or when more places are taken than `seen`:
   * then look again.
   */
  call(userId: string, seen: number): Promise<PlaceTable & { jobId: string | null }>;
  /** Says this process is there, with these jobs. Only then its places count. */
  renew(jobs: Iterable<PlaceOf>): Promise<PlaceTable>;
  /** This process takes no more jobs: its places don't count anymore. */
  quit(jobs: Iterable<PlaceOf>): Promise<void>;
};

export type PlaceOf = { userId: string; jobId: string };

/** How long an engine and its places count without `renew`. */
const LEASE_MS = 10_000;
/** How long a place is kept for a job that was called. */
const KEPT_MS = 2_000;

const ENGINES = "wf:places:engines";
const TAKEN = "wf:places:taken";
const WAITING = "wf:places:waiting";

/**
 * KEYS: engines, taken, waiting, the streamer's line. ARGV: this engine, the
 * streamer, the job, a number. Each command is one script, so processes never
 * decide on half a change. The time is Redis's, so their clocks don't matter.
 */
const START = `
  local engines, taken, waiting, line = KEYS[1], KEYS[2], KEYS[3], KEYS[4]
  local engine, streamer, job, number = ARGV[1], ARGV[2], ARGV[3], tonumber(ARGV[4])
  local time = redis.call("TIME")
  local now = time[1] * 1000 + math.floor(time[2] / 1000)
  redis.call("ZREMRANGEBYSCORE", engines, 0, now)
  redis.call("ZREMRANGEBYSCORE", taken, 0, now)
  local answer = ""
`;
const END = `
  return { answer, redis.call("ZRANGE", engines, 0, -1), redis.call("ZRANGE", taken, 0, -1), redis.call("ZRANGE", waiting, 0, -1) }
`;

const COMMANDS = {
  // Out of the line too: a job whose delay ran out is still in it. Doesn't add
  // the engine: one that is stopping may still take a job, and must stay out.
  placesTake: `
    if redis.call("ZSCORE", taken, streamer .. " " .. job) then answer = "kept" end
    redis.call("ZADD", taken, now + ${LEASE_MS}, streamer .. " " .. job)
    redis.call("ZREM", line, job)
    if redis.call("EXISTS", line) == 0 then redis.call("ZREM", waiting, streamer) end`,
  placesLeave: `redis.call("ZREM", taken, streamer .. " " .. job)`,
  placesSetAside: `
    redis.call("ZREM", taken, streamer .. " " .. job)
    redis.call("ZADD", line, number, job)
    redis.call("ZADD", waiting, "NX", now, streamer)`,
  placesCall: `
    if redis.call("ZCARD", taken) <= number then
      answer = redis.call("ZPOPMIN", line)[1] or ""
      if answer ~= "" then redis.call("ZADD", taken, now + ${KEPT_MS}, streamer .. " " .. answer) end
      redis.call("ZADD", waiting, now, streamer)
      if redis.call("EXISTS", line) == 0 then redis.call("ZREM", waiting, streamer) end
    end`,
  placesRenew: `
    redis.call("ZADD", engines, now + ${LEASE_MS}, engine)
    for i = 5, #ARGV do redis.call("ZADD", taken, now + ${LEASE_MS}, ARGV[i]) end`,
  placesQuit: `
    redis.call("ZREM", engines, engine)
    for i = 5, #ARGV do redis.call("ZREM", taken, ARGV[i]) end`,
};

/** The table in the worker's Redis, for a process that runs `concurrency` steps at once. */
export function createSharedPlaces(worker: Pick<Worker, "getBackend">, concurrency: number): SharedPlaces {
  const engine = `${crypto.randomUUID()} ${concurrency}`;
  let defined: object | undefined;

  async function run(command: keyof typeof COMMANDS, userId = "", jobId = "", number = 0, places: Iterable<PlaceOf> = []) {
    const redis = await worker.getBackend().client;
    // Once per client: after the first time only the hash of a script is sent, not its text.
    if (defined !== redis) {
      for (const [name, lua] of Object.entries(COMMANDS)) redis.defineCommand(name, { numberOfKeys: 4, lua: START + lua + END });
      defined = redis;
    }
    const members = [...places].map((place) => `${place.userId} ${place.jobId}`);
    const reply = await redis.runCommand(command, [ENGINES, TAKEN, WAITING, `${WAITING}:${userId}`, engine, userId, jobId, number, ...members]);
    const [answer, engines, taken, waiting] = reply as [string, string[], string[], string[]];
    return {
      answer,
      total: engines.reduce((sum, member) => sum + Number(member.split(" ")[1]), 0),
      taken: taken.map((member) => member.split(" ")[0]!),
      waiting,
    };
  }

  return {
    async take(userId, jobId) {
      const { answer, ...table } = await run("placesTake", userId, jobId);
      return { ...table, kept: answer === "kept" };
    },
    leave: (userId, jobId) => run("placesLeave", userId, jobId),
    setAside: (userId, jobId, since) => run("placesSetAside", userId, jobId, since),
    async call(userId, seen) {
      const { answer, ...table } = await run("placesCall", userId, "", seen);
      return { ...table, jobId: answer || null };
    },
    renew: (jobs) => run("placesRenew", "", "", 0, jobs),
    quit: async (jobs) => void (await run("placesQuit", "", "", 0, jobs)),
  };
}
