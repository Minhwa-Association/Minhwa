import { ASSOCIATION, askTool, str } from "@/lib/comms/claude";
import { CAPTION_MAX } from "@/lib/comms/posts";
import { toneLines, type Tone } from "@/lib/comms/tone";

/**
 * "Make English" (or Korean / Swedish) for an Instagram caption: the staff member's rough text, in any language,
 * becomes a clean caption in the chosen language. A person always reads and edits it before publishing.
 */
export async function polishCaption(typed: string, lang: "en" | "ko" | "sv", tone?: Tone | null): Promise<{ text: string | null; note: string | null }> {
  const NAMES = { en: "English", ko: "Korean", sv: "Swedish" } as const;
  const system =
    `You polish Instagram captions for ${ASSOCIATION}\n` +
    `Write the caption in ${NAMES[lang]}. The staff member's text may be in Korean, English or Swedish: keep its meaning, facts, names, dates, prices and order exactly; translate if needed and make it read naturally.\n` +
    "Do not add facts, promises, calls to action or emoji that are not in the text. Keep hashtags and @mentions as written (put hashtags on the last line). " +
    "Keep line breaks where they help reading. Plain, warm and simple; no sales language. Plain text only." +
    toneLines(tone);
  const { input, note } = await askTool<{ caption?: string }>({
    system, user: `Staff member's text:\n${typed.trim()}`, maxTokens: 1200,
    tool: { name: "caption", description: "The finished caption.", input_schema: { type: "object", properties: { caption: { type: "string", description: "The caption, ready to post." } }, required: ["caption"] } },
  });
  const text = str(input?.caption);
  return { text: text ? text.slice(0, CAPTION_MAX) : null, note: text ? null : (note ?? "no answer") };
}
