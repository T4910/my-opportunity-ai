import { Effect, Layer } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { REDACTED_PHONE, redactSensitive } from "../model/placeholders";
import { Llm, LlmClient, type LlmRequest } from "./Llm";
import { Redactor } from "./Redactor";
import { Store } from "./Store";

const VALUES = { phone: "+2348012345678", passport_number: "A12345678", address: "12 Allen Avenue, Ikeja" };

describe("redactSensitive", () => {
  it("matches stored phone numbers however they are written", () => {
    for (const written of ["+234 801 234 5678", "08012345678", "0801-234-5678", "(+234) 8012345678"]) {
      expect(redactSensitive(`call ${written} today`, VALUES)).toBe("call {{phone}} today");
    }
  });

  it("masks unknown phone numbers but leaves years, dates and URLs alone", () => {
    expect(redactSensitive("my new line is +44 7700 900123", VALUES)).toBe(`my new line is ${REDACTED_PHONE}`);
    const safe = "Deadline 2027-03-01, cohort of 2026, see https://x.org/jobs/12345678901";
    expect(redactSensitive(safe, VALUES)).toBe(safe);
  });

  it("matches other values case-insensitively", () => {
    expect(redactSensitive("Passport a12345678; lives at 12 allen avenue, ikeja", VALUES)).toBe(
      "Passport {{passport_number}}; lives at {{address}}",
    );
  });
});

describe("the model boundary", () => {
  it("redacts every text part of every request, whatever the pipeline sent", async () => {
    const seen: Array<LlmRequest> = [];
    const client = Layer.succeed(
      LlmClient,
      LlmClient.of({
        isConfigured: () => true,
        call: (_entry, request) => Effect.sync(() => (seen.push(request), "ok")),
      }),
    );
    const layer = Llm.layer.pipe(
      Layer.provide(client),
      Layer.provide(Store.memory().layer),
      Layer.provide(Redactor.fromValues(VALUES)),
    );
    await Effect.runPromise(
      Llm.use((llm) =>
        llm.text("chat", {
          system: `Profile: lives at ${VALUES.address}`,
          messages: [
            { role: "user", content: "my number is 0801 234 5678" },
            { role: "user", content: [{ type: "text", content: `passport ${VALUES.passport_number}` }] },
          ],
        }),
      ).pipe(Effect.provide(layer)),
    );
    const sent = JSON.stringify(seen[0]);
    expect(sent).not.toMatch(/Allen|A12345678|0801 234 5678/);
    expect(sent).toContain("{{address}}");
    expect(sent).toContain("{{phone}}");
    expect(sent).toContain("{{passport_number}}");
  });
});
