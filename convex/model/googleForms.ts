/**
 * Google Forms: read the questions from a public form page and build a
 * pre-filled link (`viewform?usp=pp_url&entry.N=value`).
 *
 * The form page embeds its structure as `FB_PUBLIC_LOAD_DATA_`, a nested
 * array. Its layout is undocumented, so parsing is defensive: anything that
 * does not look like a question is skipped.
 */

export type FormQuestion = {
  entryId: string;
  title: string;
  description: string;
  type: "short" | "paragraph" | "choice" | "dropdown" | "checkbox" | "date" | "time" | "scale" | "other";
  options: Array<string>;
  required: boolean;
};

const TYPE_CODES: Record<number, FormQuestion["type"]> = {
  0: "short",
  1: "paragraph",
  2: "choice",
  3: "dropdown",
  4: "checkbox",
  5: "scale",
  9: "date",
  10: "time",
};

export function isGoogleFormUrl(url: string): boolean {
  return /^https:\/\/(docs\.google\.com\/forms\/|forms\.gle\/)/i.test(url);
}

/** Extracts the JSON payload assigned to FB_PUBLIC_LOAD_DATA_. */
function extractPayload(html: string): unknown {
  const start = html.indexOf("FB_PUBLIC_LOAD_DATA_");
  if (start < 0) return null;
  const open = html.indexOf("[", start);
  if (open < 0) return null;
  // Walk to the matching bracket, skipping over strings.
  let depth = 0;
  let inString = false;
  for (let i = open; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "[") depth++;
    else if (ch === "]" && --depth === 0) {
      try {
        return JSON.parse(html.slice(open, i + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function parseGoogleForm(html: string): { title: string; questions: Array<FormQuestion> } | null {
  const data = extractPayload(html);
  if (!Array.isArray(data) || !Array.isArray(data[1])) return null;
  const formTitle = typeof data[3] === "string" ? data[3] : typeof data[1][8] === "string" ? data[1][8] : "";
  const items = Array.isArray(data[1][1]) ? (data[1][1] as Array<unknown>) : [];
  const questions: Array<FormQuestion> = [];
  for (const item of items) {
    if (!Array.isArray(item)) continue;
    const [, title, description, typeCode, answers] = item as [unknown, unknown, unknown, unknown, unknown];
    if (!Array.isArray(answers) || answers.length !== 1 || !Array.isArray(answers[0])) continue;
    const answer = answers[0] as Array<unknown>;
    const entryId = answer[0];
    if (typeof entryId !== "number") continue;
    const options = Array.isArray(answer[1])
      ? (answer[1] as Array<unknown>)
          .map((o) => (Array.isArray(o) && typeof o[0] === "string" ? o[0] : null))
          .filter((o): o is string => o !== null && o !== "")
      : [];
    questions.push({
      entryId: String(entryId),
      title: typeof title === "string" ? title : "",
      description: typeof description === "string" ? description : "",
      type: (typeof typeCode === "number" ? TYPE_CODES[typeCode] : undefined) ?? "other",
      options,
      required: answer[2] === 1 || answer[2] === true,
    });
  }
  return { title: formTitle, questions };
}

/** `answers` maps entry ids to values; empty answers are left out of the URL. */
export function buildPrefillUrl(formUrl: string, answers: ReadonlyArray<{ entryId: string; value: string }>): string {
  const url = new URL(formUrl);
  url.pathname = url.pathname.replace(/\/(viewform|edit|formResponse)?\/?$/, "/viewform");
  url.search = "";
  url.hash = "";
  url.searchParams.set("usp", "pp_url");
  for (const { entryId, value } of answers) {
    if (value.trim()) url.searchParams.append(`entry.${entryId}`, value);
  }
  return url.toString();
}
