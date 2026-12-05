/**
 * Single-owner sign-in with Google.
 *
 * One OAuth consent gives both the web session and the Gmail refresh token
 * (`gmail.compose`, for drafts). The Google Cloud project should use the
 * "Personal" user type so only the owner can authorise; OWNER_EMAIL is also
 * checked here.
 */
import { v } from "convex/values";
import { httpAction, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import { encryptString, randomToken, sha256Hex } from "./lib/crypto";
import { optionalEnv, requiredEnv, siteUrl } from "./lib/env";
import { SESSION_TTL_MS, ownerMutation, ownerQuery, sessionIsValid } from "./lib/owner";

export const GOOGLE_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/gmail.compose"];
const STATE_TTL_MS = 10 * 60 * 1000;

function callbackUrl(): string {
  return `${requiredEnv("CONVEX_SITE_URL").replace(/\/+$/, "")}/auth/google/callback`;
}

/** Only same-site relative paths may be used as post-login destinations. */
export function safeReturnTo(value: string | null): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  return value;
}

export const checkSession = internalQuery({
  args: { sessionToken: v.string() },
  handler: (ctx, { sessionToken }) => sessionIsValid(ctx, sessionToken, Date.now()),
});

export const createState = internalMutation({
  args: { state: v.string(), returnTo: v.string() },
  handler: async (ctx, { state, returnTo }) => {
    await ctx.db.insert("oauthStates", { state, returnTo, expiresAt: Date.now() + STATE_TTL_MS });
    const account = await ctx.db.query("googleAccount").first();
    return { hasRefreshToken: account !== null };
  },
});

export const consumeState = internalMutation({
  args: { state: v.string() },
  handler: async (ctx, { state }) => {
    const row = await ctx.db
      .query("oauthStates")
      .withIndex("by_state", (q) => q.eq("state", state))
      .unique();
    if (!row) return null;
    await ctx.db.delete(row._id);
    return row.expiresAt > Date.now() ? row.returnTo : null;
  },
});

export const completeSignIn = internalMutation({
  args: {
    email: v.string(),
    scope: v.string(),
    refreshTokenEnc: v.union(v.string(), v.null()),
    sessionTokenHash: v.string(),
  },
  handler: async (ctx, { email, scope, refreshTokenEnc, sessionTokenHash }) => {
    const now = Date.now();
    const account = await ctx.db.query("googleAccount").first();
    if (account) {
      await ctx.db.patch(account._id, {
        email,
        scope,
        refreshTokenEnc: refreshTokenEnc ?? account.refreshTokenEnc,
        updatedAt: now,
      });
    } else if (refreshTokenEnc) {
      await ctx.db.insert("googleAccount", { email, scope, refreshTokenEnc, updatedAt: now });
    }
    await ctx.db.insert("sessions", { tokenHash: sessionTokenHash, expiresAt: now + SESSION_TTL_MS });
  },
});

export const pruneExpired = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    for (const s of await ctx.db.query("sessions").collect()) if (s.expiresAt <= now) await ctx.db.delete(s._id);
    for (const s of await ctx.db.query("oauthStates").collect()) if (s.expiresAt <= now) await ctx.db.delete(s._id);
  },
});

export const me = ownerQuery({
  args: {},
  handler: async (ctx) => {
    const account = await ctx.db.query("googleAccount").first();
    return {
      email: account?.email ?? optionalEnv("OWNER_EMAIL") ?? "",
      gmailConnected: account !== null && account.scope.includes("gmail.compose"),
    };
  },
});

export const signOut = ownerMutation({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const tokenHash = await sha256Hex(token);
    const session = await ctx.db
      .query("sessions")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", tokenHash))
      .unique();
    if (session) await ctx.db.delete(session._id);
  },
});

// ---- HTTP ----------------------------------------------------------------

export const googleStart = httpAction(async (ctx, request) => {
  const url = new URL(request.url);
  const state = randomToken(24);
  const returnTo = safeReturnTo(url.searchParams.get("returnTo"));
  const { hasRefreshToken } = await ctx.runMutation(internal.auth.createState, { state, returnTo });
  const params = new URLSearchParams({
    client_id: requiredEnv("GOOGLE_CLIENT_ID"),
    redirect_uri: callbackUrl(),
    response_type: "code",
    scope: GOOGLE_SCOPES.join(" "),
    access_type: "offline",
    include_granted_scopes: "true",
    // Ask for consent (which re-issues a refresh token) only when we have none.
    prompt: hasRefreshToken ? "select_account" : "consent",
    login_hint: optionalEnv("OWNER_EMAIL") ?? "",
    state,
  });
  return Response.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`, 302);
});

function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const part = jwt.split(".")[1];
  if (!part) throw new Error("Malformed id_token");
  const json = atob(part.replace(/-/g, "+").replace(/_/g, "/"));
  return JSON.parse(json) as Record<string, unknown>;
}

function signInError(message: string): Response {
  return Response.redirect(`${siteUrl()}/auth/callback#error=${encodeURIComponent(message)}`, 302);
}

export const googleCallback = httpAction(async (ctx, request) => {
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  const code = url.searchParams.get("code");
  const googleError = url.searchParams.get("error");
  if (googleError) return signInError(`Google refused sign-in: ${googleError}`);
  if (!state || !code) return signInError("Missing state or code");

  const returnTo = await ctx.runMutation(internal.auth.consumeState, { state });
  if (returnTo === null) return signInError("Sign-in link expired. Try again.");

  const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: requiredEnv("GOOGLE_CLIENT_ID"),
      client_secret: requiredEnv("GOOGLE_CLIENT_SECRET"),
      redirect_uri: callbackUrl(),
      grant_type: "authorization_code",
    }),
  });
  if (!tokenResponse.ok) return signInError(`Token exchange failed (${tokenResponse.status})`);
  const tokens = (await tokenResponse.json()) as {
    id_token?: string;
    refresh_token?: string;
    scope?: string;
  };
  if (!tokens.id_token) return signInError("Google returned no identity");

  // The id_token came straight from Google's token endpoint over TLS, so its
  // claims can be read without verifying the signature (OIDC Core 3.1.3.7).
  const claims = decodeJwtPayload(tokens.id_token);
  const email = typeof claims.email === "string" ? claims.email.toLowerCase() : "";
  const owner = requiredEnv("OWNER_EMAIL").toLowerCase();
  if (claims.email_verified !== true || email !== owner)
    return signInError("This app only accepts its owner's account.");

  const refreshTokenEnc = tokens.refresh_token
    ? await encryptString(tokens.refresh_token, requiredEnv("ENCRYPTION_KEY"))
    : null;
  const sessionToken = randomToken(32);
  await ctx.runMutation(internal.auth.completeSignIn, {
    email,
    scope: tokens.scope ?? "",
    refreshTokenEnc,
    sessionTokenHash: await sha256Hex(sessionToken),
  });
  const fragment = new URLSearchParams({ token: sessionToken, returnTo });
  return Response.redirect(`${siteUrl()}/auth/callback#${fragment}`, 302);
});

/** The encrypted refresh token for Gmail drafts, if the account granted it. */
export const gmailToken = internalQuery({
  args: {},
  handler: async (ctx) => {
    const account = await ctx.db.query("googleAccount").first();
    return account && account.scope.includes("gmail.compose") ? account.refreshTokenEnc : null;
  },
});
