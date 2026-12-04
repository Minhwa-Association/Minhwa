/**
 * The Inbox's words about who we are, plus the AI door re-exported for the Inbox files.
 * The model call itself lives in lib/ai.ts (provider chosen by AI_PROVIDER).
 */
export { askTool, str } from "@/lib/ai";

export const ASSOCIATION = "a small Swedish nonprofit — an art association teaching Korean folk painting (minhwa) in Stockholm. " +
  "It runs weekly painting sessions members book in an app (seats, waiting list, monthly passes), sells painting material to members, " +
  "takes part in fairs and school projects, and answers the public on Instagram and by e-mail (Swedish, English, Korean).";
