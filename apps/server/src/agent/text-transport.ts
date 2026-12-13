import { LANGS, type Lang, type Phase } from '@naadi/core';
import type { BrainCall, OpenAIClient } from './openai.js';
import { TOOL_DECLARATIONS, textBrainInput, textBrainInstructions } from './prompts.js';

/**
 * The text transport: how Tamil, Telugu, Kannada, Malayalam, Bengali and Marathi reach the agent coach. There is no Live voice for
 * them. The browser listens through the speech proxy (ElevenLabs Scribe) and posts each finished transcript; the server turns it
 * into a caller utterance exactly as it does for a finished Live utterance (`AgentSession.textUtterance`). The reasoning model
 * only chooses tools, which go through the same gate; every spoken line is a recorded clip from `lines.ts` in that language.
 */

/** The languages the text transport serves. English and Hindi stay on Live. */
export const TEXT_LANGS = ['ta', 'te', 'kn', 'ml', 'bn', 'mr'] as const satisfies readonly Lang[];
export type TextLang = (typeof TEXT_LANGS)[number];
export const isTextLang = (l: unknown): l is TextLang => (TEXT_LANGS as readonly unknown[]).includes(l) && (LANGS as readonly unknown[]).includes(l);

/** What the brain is given for one caller utterance, and the function calls it chooses. Never its words. */
export interface BrainInput {
  text: string;
  phase: Phase;
  counting: boolean;
  facts: readonly string[];
  lang: Lang;
}
export type TextBrain = (input: BrainInput) => Promise<BrainCall[]>;

/** The reasoning model as a text session's brain. Only calls to the coach's own tools are kept. */
export function reasoningBrain(openai: OpenAIClient, model: string): TextBrain {
  const allowed = new Set(TOOL_DECLARATIONS.map((t) => (t as { name: string }).name));
  return async (i) => {
    const calls = await openai.respond({ model, instructions: textBrainInstructions(i.lang), input: textBrainInput(i), tools: TOOL_DECLARATIONS });
    return calls.filter((c) => allowed.has(c.name));
  };
}
