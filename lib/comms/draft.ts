import { ASSOCIATION, askTool, str } from "@/lib/comms/claude";
import { toneLines, type Tone } from "@/lib/comms/tone";
import type { Channel, MessageRow } from "@/lib/comms/types";

/**
 * A reply draft for one conversation. The person at the Inbox may have typed nothing (write a reply), or
 * a rough text in English or Korean (turn it into the reply). A person always reads and sends it — never automatic.
 */
export async function draftReply(opts: { channel: Channel; counterpart: string; messages: Pick<MessageRow, "direction" | "text" | "sent_at">[]; typed: string; lang?: "auto" | "en" | "sv" | "ko"; tone?: Tone | null; comment?: boolean }): Promise<{ text: string | null; note: string | null }> {
  const convo = opts.messages.slice(-12).map((m) => `${m.direction === "in" ? "THEM" : "US"}: ${(m.text ?? "(no text)").slice(0, 800)}`).join("\n");
  const NAMES = { en: "English", sv: "Swedish", ko: "Korean" } as const;
  const language = opts.lang && opts.lang !== "auto"
    ? `Language: write the reply in ${NAMES[opts.lang]}, whatever language they or the staff member wrote in.\n`
    : "Language: English is the main language. Answer in Korean only if THEY wrote their last message in Korean; in every other case (Swedish too) answer in English.\n";
  const system =
    `You write reply drafts for ${ASSOCIATION}\n` +
    `Channel: ${opts.comment ? "public reply under a comment on our Instagram post — one or two short sentences, friendly, everyone can read it, no private details; for anything personal invite them to send a direct message" : opts.channel === "instagram" ? "Instagram direct message — short, friendly, like a chat, at most 3 sentences, no greeting formula, no signature" : "e-mail — polite and clear, greeting, answer, next step, sign as Minhwa Association"}.\n` +
    language +
    "If the staff member typed a rough text (any language), keep its meaning and facts exactly and only translate and polish it.\n" +
    "If nothing was typed, answer their last message from what the conversation says. Never invent prices, dates, free seats or promises: " +
    "where a fact is missing put a short placeholder in square brackets, like [price]. Booking happens in the app at app.minhwa.org.\n" +
    "No emoji unless they used one. Plain text only." +
    toneLines(opts.tone);
  const user = `Conversation with ${opts.counterpart} (oldest first):\n${convo || "(no messages yet)"}\n\nStaff member typed:\n${opts.typed.trim() || "(nothing — write the reply)"}`;
  const { input, note } = await askTool<{ reply?: string }>({
    system, user, maxTokens: opts.channel === "email" ? 1800 : 600,
    tool: { name: "reply_draft", description: "The reply text to put in the reply box.", input_schema: { type: "object", properties: { reply: { type: "string", description: "The reply, ready to send." } }, required: ["reply"] } },
  });
  const text = str(input?.reply);
  return { text: text ? text.slice(0, opts.channel === "email" ? 8000 : 1000) : null, note: text ? null : (note ?? "no draft") };
}
