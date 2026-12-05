/**
 * Deterministic check for text that reads as machine-written.
 *
 * Phrase lists adapted from petems/unsloppify and hardikpandya/stop-slop (both
 * MIT) plus Wikipedia's "Signs of AI writing". The check only flags; the
 * writing pipeline asks the model to rewrite the flagged spans, and fixes
 * punctuation itself.
 */

export type SlopFinding = { rule: string; excerpt: string; advice: string };

const STOCK_PHRASES: ReadonlyArray<string> = [
  "i hope this (email|message|note) finds you well",
  "i am writing to express my (keen |strong )?interest",
  "i am thrilled",
  "i am excited to apply",
  "i was thrilled",
  "delve(s|d)? into",
  "tapestry",
  "testament to",
  "in today'?s (fast-paced|ever-evolving|rapidly evolving|dynamic) (world|landscape)",
  "ever-evolving",
  "navigat(e|ing) the (complexities|landscape)",
  "a unique blend",
  "leverag(e|ing) my",
  "seamless(ly)?",
  "synerg(y|ies)",
  "passionate about",
  "unwavering",
  "meticulous(ly)?",
  "showcas(e|ing)",
  "foster(ing)? (a|an) (culture|environment)",
  "embark(ing)? on",
  "elevate",
  "realm of",
  "multifaceted",
  "pivotal",
  "robust understanding",
  "invaluable",
  "i am confident that",
  "align(s)? perfectly",
  "perfect fit",
  "thank you for (your time and )?consideration\\.? i look forward",
  "please do not hesitate to",
  "don'?t hesitate to",
  "at the end of the day",
  "it'?s worth noting",
  "it is important to note",
  "in conclusion",
  "furthermore,",
  "moreover,",
  "additionally,",
];

const STOCK_PATTERN = new RegExp(`\\b(${STOCK_PHRASES.join("|")})`, "gi");

export const DEFAULT_WORD_LIMIT = 200;
const UNIFORM_MIN_SENTENCES = 6;
const UNIFORM_MAX_VARIATION = 0.2;

function sentences(text: string): Array<string> {
  return text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/)
    .map((s) => s.trim())
    .filter((s) => s.split(" ").length >= 3);
}

export function wordCount(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

export function checkSlop(text: string, options: { wordLimit?: number } = {}): Array<SlopFinding> {
  const findings: Array<SlopFinding> = [];

  for (const match of text.matchAll(STOCK_PATTERN)) {
    findings.push({ rule: "stock-phrase", excerpt: match[0], advice: "Say the specific thing instead." });
  }

  if (/[—–]/.test(text)) {
    findings.push({ rule: "em-dash", excerpt: "—", advice: "Use a comma, colon or full stop." });
  }

  for (const match of text.matchAll(/\bnot only\b[^.!?]{0,120}\bbut( also)?\b/gi)) {
    findings.push({ rule: "not-only-but", excerpt: match[0], advice: "State the stronger point directly." });
  }

  for (const match of text.matchAll(
    /\b(it'?s|this is|that'?s) not (just |only |merely )?[^.,;!?]{1,60}[,;] (it'?s|but)\b/gi,
  )) {
    findings.push({ rule: "not-x-but-y", excerpt: match[0], advice: "Drop the contrast framing." });
  }

  for (const match of text.matchAll(/\b(\w+(?: \w+)?), (\w+(?: \w+)?),? and (\w+(?: \w+)?)\b/g)) {
    // Lists of three are a tell only in rhythm-y prose, not in plain lists of
    // tools or documents; flag them only when all three items are adjectives
    // or abstract nouns ending in common suffixes.
    const items = [match[1], match[2], match[3]].map((s) => (s ?? "").toLowerCase());
    if (items.every((w) => /(ive|ous|ful|ent|ant|ing|ity|ness|tion)$/.test(w))) {
      findings.push({ rule: "tricolon", excerpt: match[0], advice: "Keep the one item that matters." });
    }
  }

  // Human prose of a few sentences often varies by only ~25%, so the bar is
  // lower and needs more sentences before it says anything.
  const lengths = sentences(text).map((s) => s.split(" ").length);
  if (lengths.length >= UNIFORM_MIN_SENTENCES) {
    const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length;
    const sd = Math.sqrt(lengths.reduce((a, b) => a + (b - mean) ** 2, 0) / lengths.length);
    if (sd / mean < UNIFORM_MAX_VARIATION) {
      findings.push({
        rule: "uniform-sentences",
        excerpt: `${lengths.length} sentences of ~${Math.round(mean)} words`,
        advice: "Vary sentence length; mix short and long.",
      });
    }
  }

  if (options.wordLimit !== undefined) {
    const words = wordCount(text);
    if (words > options.wordLimit) {
      findings.push({
        rule: "too-long",
        excerpt: `${words} words`,
        advice: `Cut to under ${options.wordLimit} words.`,
      });
    }
  }
  return findings;
}

/** Punctuation fixes that need no model. */
export function autoFix(text: string): string {
  return text
    .replace(/\s*—\s*/g, ", ")
    .replace(/(\d)\s*–\s*(\d)/g, "$1-$2")
    .replace(/\s+–\s+/g, ", ")
    .replace(/,\s*,/g, ",")
    .replace(/[ \t]+\n/g, "\n");
}

export const WRITING_RULES = `Writing rules (follow strictly):
- Sound like the applicant's own writing samples: their vocabulary, sentence length and tone.
- Concrete facts only: names, numbers, projects, results. No adjectives about yourself.
- No em dashes. No "I hope this email finds you well", "I am writing to express my interest", "passionate", "delve", "leverage", "thrilled", "testament", "tapestry", "seamless", "pivotal", "invaluable", "furthermore", "moreover".
- No "not only… but also" and no "it's not X, it's Y" framing. No lists of three adjectives.
- Vary sentence length. Short sentences are fine.
- Never write passport numbers, dates of birth, phone numbers, home addresses or referee contact details. Use the placeholders given instead.`;
