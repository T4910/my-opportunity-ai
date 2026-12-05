import { Effect, Layer } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { REDACTED_PHONE, redactSensitive } from "../model/placeholders";
import { Llm, LlmClient, type LlmRequest } from "./Llm";
import { readCapped } from "./Notifier";
import { Redactor, redactHtml } from "./Redactor";
import { Store } from "./Store";

const VALUES = { phone: "+2348012345678", passport_number: "A12345678", address: "12 Allen Avenue, Ikeja" };

describe("redactSensitive", () => {
  it("matches stored phone numbers however they are written", () => {
    for (const written of [
      "+234 801 234 5678",
      "08012345678",
      "0801-234-5678",
      "(+234) 8012345678",
      "0801/234/5678",
      "+234 (0) 801 234 5678",
      "234.801.234.5678",
    ]) {
      expect(redactSensitive(`call ${written} today`, VALUES)).toBe("call {{phone}} today");
    }
  });

  it("masks unknown phone numbers but leaves years, dates and URLs alone", () => {
    expect(redactSensitive("my new line is +44 7700 900123", VALUES)).toBe(`my new line is ${REDACTED_PHONE}`);
    const safe = "Deadline 2027-03-01, cohort of 2026, see https://x.org/jobs/12345678901";
    expect(redactSensitive(safe, VALUES)).toBe(safe);
  });

  it("masks numbers after key/value punctuation but leaves link ids alone", () => {
    expect(redactSensitive("phone=08012345678", {})).toBe(`phone=${REDACTED_PHONE}`);
    expect(redactSensitive("tel:+447700900123; ref/08012345678", {})).toBe(
      `tel:${REDACTED_PHONE}; ref/${REDACTED_PHONE}`,
    );
    const link = "see https://x.org/jobs/12345678901?id=08012345678 and www.y.org/p/12345678901";
    expect(redactSensitive(link, {})).toBe(link);
    for (const gap of [" ", "\n"]) {
      expect(redactSensitive(`https://example.org/2027${gap}09012345678`, {})).toBe(
        `https://example.org/2027${gap}${REDACTED_PHONE}`,
      );
    }
  });

  it("keeps dates, times, grades, year ranges and amounts intact", () => {
    for (const safe of [
      "Deadline 2027-03-01 23:59 UTC",
      "GPA 4.50 (2022-2026)",
      "Stipend ₦1,500,000,000 per year",
      "Interview 01/03/2027 at 09:30, cohort 2026/27",
      "Study period 2022 - 2026, GPA 4.50",
    ]) {
      expect(redactSensitive(safe, VALUES)).toBe(safe);
    }
    // Date-shaped pieces of a longer number are not set aside.
    for (const phone of [
      "06.12.34.56.78",
      "080 12.34.5678",
      "0803-12.34.5678",
      "01/03/2027 1234",
      "080–1234–5678",
      "080—1234—5678",
    ]) {
      expect(redactSensitive(`call ${phone} today`, {})).toBe(`call ${REDACTED_PHONE} today`);
    }
    expect(redactSensitive("Deadline 2027-03-01; call 0703 555 1234 5", VALUES)).toBe(
      `Deadline 2027-03-01; call ${REDACTED_PHONE}`,
    );
  });

  it("matches a stored number written with a trunk zero", () => {
    const stored = { phone: "+234 (0) 801 234 5678" };
    for (const written of ["0801.23.45.678", "+2348012345678", "+234 (0) 801 234 5678"]) {
      expect(redactSensitive(`call ${written}`, stored)).toBe("call {{phone}}");
    }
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
            { role: "user", content: "https://example.org/2027\n09012345678" },
            { role: "user", content: [{ type: "text", content: `passport ${VALUES.passport_number}` }] },
          ],
        }),
      ).pipe(Effect.provide(layer)),
    );
    const sent = JSON.stringify(seen[0]);
    expect(sent).not.toMatch(/Allen|A12345678|0801 234 5678|09012345678/);
    expect(sent).toContain("https://example.org/2027");
    expect(sent).toContain("{{address}}");
    expect(sent).toContain("{{phone}}");
    expect(sent).toContain("{{passport_number}}");
  });
});

describe("the Telegram boundary", () => {
  it("redacts values inside escaped HTML and keeps the markup", async () => {
    const html = "<b>Address:</b> 12 A &amp; B Road &lt;home&gt; — call 0801 234 5678";
    const out = await Effect.runPromise(
      redactHtml(html).pipe(Effect.provide(Redactor.fromValues({ address: "12 A & B Road", phone: "+2348012345678" }))),
    );
    expect(out).toBe("<b>Address:</b> {{address}} &lt;home&gt; — call {{phone}}");
  });

  it("masks unknown numbers in reminder text, whatever the separators", async () => {
    const reminder = "⏰ 3 days: <b>Call 080–1234–5678 &amp; phone=09012345678</b>";
    const out = await Effect.runPromise(redactHtml(reminder).pipe(Effect.provide(Redactor.fromValues({}))));
    expect(out).toBe(`⏰ 3 days: <b>Call ${REDACTED_PHONE} &amp; phone=${REDACTED_PHONE}</b>`);
  });

  it("does not let a link carry a phone number past the Telegram boundary", async () => {
    const out = await Effect.runPromise(
      redactHtml("<b>https://example.org/2027 09012345678</b>").pipe(Effect.provide(Redactor.fromValues({}))),
    );
    expect(out).toBe(`<b>https://example.org/2027 ${REDACTED_PHONE}</b>`);
  });

  it("refuses downloads past the byte limit even without size headers", async () => {
    const tooBig = () => new Error("too big");
    const body = (n: number) => new Response(new Uint8Array(n));
    await expect(readCapped(body(11), 10, tooBig)).rejects.toThrow("too big");
    expect((await readCapped(body(10), 10, tooBig)).byteLength).toBe(10);
  });
});
