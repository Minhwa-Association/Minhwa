"use client";
import { useState } from "react";
import { CaptionBox } from "./CaptionBox";

/** The caption box inside the draft page's form (keeps the text in the form field "caption"). */
export function DraftCaption({ initial }: { initial: string }) {
  const [caption, setCaption] = useState(initial);
  return <CaptionBox name="caption" value={caption} onChange={setCaption} />;
}
