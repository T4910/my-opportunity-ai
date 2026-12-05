/**
 * Gmail drafts. Creates drafts only: the app never calls `messages.send` or
 * `drafts.send`, and the OAuth scope (`gmail.compose`) is the narrowest one
 * that allows drafts.
 */
import { Context, Effect, Layer } from "effect";
import { buildMime, toBase64Url, type MimeAttachment } from "../model/mime";
import { truncate } from "../model/text";
import { ProviderCallError } from "./errors";

export type DraftMessage = { to: string; subject: string; body: string; attachments: ReadonlyArray<MimeAttachment> };

const KEY = "gmail";
const fail = (message: string, cause: unknown = null) => new ProviderCallError({ key: KEY, message, cause });

export class Gmail extends Context.Service<
  Gmail,
  { createDraft(message: DraftMessage): Effect.Effect<{ id: string }, ProviderCallError> }
>()("opportunitist/services/Gmail") {
  /**
   * `credentials` resolves the stored refresh token and OAuth client lazily,
   * so actions that never draft do not need Google configured.
   */
  static live(
    credentials: () => Promise<{ refreshToken: string; clientId: string; clientSecret: string } | null>,
  ): Layer.Layer<Gmail> {
    const request = (label: string, url: string, init: RequestInit) =>
      Effect.tryPromise({
        try: async () => {
          const response = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
          const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
          if (!response.ok) throw new Error(`HTTP ${response.status}: ${truncate(JSON.stringify(body), 300)}`);
          return body;
        },
        catch: (cause) => fail(`${label}: ${cause instanceof Error ? cause.message : String(cause)}`, cause),
      });

    const accessToken = Effect.gen(function* () {
      const creds = yield* Effect.tryPromise({
        try: credentials,
        catch: (cause) => fail("credentials unavailable", cause),
      });
      if (!creds) return yield* fail("Google account not connected; sign in again on the web app");
      const body = yield* request("token refresh", "https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: creds.refreshToken,
          client_id: creds.clientId,
          client_secret: creds.clientSecret,
        }),
      });
      if (typeof body.access_token !== "string") return yield* fail("token refresh returned no access token");
      return body.access_token;
    });

    return Layer.succeed(
      Gmail,
      Gmail.of({
        createDraft: (message) =>
          Effect.gen(function* () {
            const token = yield* accessToken;
            const raw = toBase64Url(buildMime(message));
            const body = yield* request("drafts.create", "https://gmail.googleapis.com/gmail/v1/users/me/drafts", {
              method: "POST",
              headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
              body: JSON.stringify({ message: { raw } }),
            });
            if (typeof body.id !== "string") return yield* fail("drafts.create returned no id");
            return { id: body.id };
          }),
      }),
    );
  }

  /** Records drafts for tests; `failWith` simulates an API error. */
  static recording(options: { failWith?: string } = {}) {
    const drafts: Array<DraftMessage> = [];
    const layer = Layer.succeed(
      Gmail,
      Gmail.of({
        createDraft: (message) =>
          options.failWith
            ? Effect.fail(fail(options.failWith))
            : Effect.sync(() => {
                drafts.push(message);
                return { id: `draft-${drafts.length}` };
              }),
      }),
    );
    return { layer, drafts };
  }
}
