import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Tone (v26): how the association sounds, set by Admin / Manager in Inbox → Settings. Three separate tones:
 * posts · Instagram replies (DMs and comments) · e-mail replies. Each is a description plus example texts,
 * added to every AI draft of that kind. Empty = the neutral default.
 */
export type ToneKind = "posts" | "ig" | "email";
export type Tone = { description: string | null; examples: string | null };

export async function readTone(supabase: SupabaseClient, kind: ToneKind): Promise<Tone | null> {
  try {
    const { data } = await supabase.from("settings").select(`tone_${kind}, tone_${kind}_examples`).eq("id", 1).maybeSingle();
    const row = data as Record<string, string | null> | null;
    if (!row) return null;
    const description = row[`tone_${kind}`]?.trim() || null, examples = row[`tone_${kind}_examples`]?.trim() || null;
    return description || examples ? { description, examples } : null;
  } catch {
    return null; // before migration v26
  }
}

/** The lines added to a system prompt. */
export function toneLines(t: Tone | null | undefined): string {
  if (!t) return "";
  return (t.description ? `\nTone to keep (set by the association): ${t.description}` : "") +
    (t.examples ? `\nExamples of texts in this tone (match their voice, length and style; do not copy their content):\n${t.examples}` : "");
}
