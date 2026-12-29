/** Timers in Twitch chat: the database has the same limits (migration chat_timers). */
export const TIMER_LIMITS = { timers: 20, name: 40, messages: 10, text: 500, minMinutes: 5, maxMinutes: 24 * 60, maxChatMessages: 1000 } as const;
