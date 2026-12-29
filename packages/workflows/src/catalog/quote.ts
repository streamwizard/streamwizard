import { QUOTE_LIMITS } from "@repo/schemas/quotes";
import { z } from "zod";
import { isOneVariable } from "../variables/resolve";
import { defineAction, type OutputDef, type StepDef } from "./types";
import { ways } from "./ways";

/**
 * Quotes: what somebody said on stream, with a number, the day and the game.
 * The streamer sees and changes them on the Quotes tab of the Commands page.
 * Like the steps of `!cmd`, each has a way out per outcome, so what the bot
 * says about it is a text in the workflow.
 */

const NUMBER: OutputDef = { key: "number", label: "Number of the quote", type: "number" };
const TEXT: OutputDef = { key: "text", label: "The quote", type: "string" };

export const quoteGet = defineAction({
  type: "quote.get",
  kind: "action",
  provider: "quote",
  label: "Get a quote",
  icon: "quote",
  help: "Looks up one of your quotes: a random one, one by its number, or one with a word in it.",
  config: z.object({ find: z.string().trim().max(200).default("") }),
  fields: [{ key: "find", label: "Which quote", input: "template", placeholder: "A random one", help: "A number, or a word that's in it. Empty: a random one." }],
  outputs: [
    NUMBER,
    TEXT,
    { key: "gameAndDate", label: "Game and date", type: "string" },
    { key: "game", label: "Game", type: "string" },
    { key: "date", label: "Date", type: "string" },
  ],
  branches: ways({ done: "Found", missing: "Not found" }),
  summary: (c) => (c.find === "" ? "Get a random quote" : `Get a quote: ${c.find}`),
});

export const quoteSave = defineAction({
  type: "quote.save",
  kind: "action",
  provider: "quote",
  label: "Save a quote",
  icon: "circle-plus",
  help: "Saves something that was said, with today's date and your game.",
  config: z.object({ text: z.string().trim().min(1).max(500) }),
  fields: [{ key: "text", label: "The quote", input: "template", placeholder: "I'm not lost, I'm exploring", help: `At most ${QUOTE_LIMITS.text} characters.` }],
  outputs: [NUMBER, TEXT],
  branches: ways({ done: "Saved", refused: "Empty or too long", full: "No room left" }),
  skippedInTest: "No quote is saved in a test run.",
  summary: (c) => `Save a quote: ${c.text}`,
});

const isNumber = (value: string) => isOneVariable(value) || /^\d+$/.test(value);

export const quoteRemove = defineAction({
  type: "quote.remove",
  kind: "action",
  provider: "quote",
  label: "Remove a quote",
  icon: "circle-minus",
  help: "Removes one of your quotes by its number. The other ones keep theirs.",
  config: z.object({ number: z.string().trim().max(200).refine(isNumber, "Put one number here, like 12.") }),
  fields: [{ key: "number", label: "Number of the quote", input: "template", oneNumber: true, min: 1, placeholder: "12" }],
  outputs: [{ key: "number", label: "Number they typed", type: "string" }],
  branches: ways({ done: "Removed", missing: "Doesn't exist" }),
  skippedInTest: "No quote is removed in a test run.",
  summary: (c) => `Remove quote ${c.number}`,
});

export const QUOTE_STEPS: readonly StepDef[] = [quoteGet, quoteSave, quoteRemove];
