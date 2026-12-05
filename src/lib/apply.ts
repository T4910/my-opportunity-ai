import type { Doc } from "../../convex/_generated/dataModel";

/** Where `?go=apply` sends the user: a pre-filled Google Form, else the portal or official page. */
export function applyTarget(
  o: Pick<Doc<"opportunities">, "prefilledFormUrl" | "applyMethod" | "officialUrl">,
): string | null {
  return o.prefilledFormUrl ?? o.applyMethod.url ?? o.officialUrl;
}
