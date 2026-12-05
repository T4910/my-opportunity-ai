/**
 * Owner-only function builders.
 *
 * The app has exactly one user. The web client holds a random session token
 * (issued after Google sign-in, see convex/auth.ts) and passes it as the
 * `sessionToken` argument; only its SHA-256 hash is stored. Telegram traffic
 * never goes through these builders: it is authorised by chat id in the
 * webhook and handled by internal functions.
 */
import { ConvexError, v } from "convex/values";
import { customAction, customMutation, customQuery } from "convex-helpers/server/customFunctions";
import { action, mutation, query } from "../_generated/server";
import type { QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { sha256Hex } from "./crypto";

export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export async function sessionIsValid(ctx: Pick<QueryCtx, "db">, token: string, now: number): Promise<boolean> {
  if (token.length < 20) return false;
  const tokenHash = await sha256Hex(token);
  const session = await ctx.db
    .query("sessions")
    .withIndex("by_tokenHash", (q) => q.eq("tokenHash", tokenHash))
    .unique();
  return session !== null && session.expiresAt > now;
}

function unauthorized(): ConvexError<{ code: "UNAUTHORIZED" }> {
  return new ConvexError({ code: "UNAUTHORIZED" as const });
}

export const ownerQuery = customQuery(query, {
  args: { sessionToken: v.string() },
  input: async (ctx, { sessionToken }) => {
    if (!(await sessionIsValid(ctx, sessionToken, Date.now()))) throw unauthorized();
    return { ctx: {}, args: {} };
  },
});

export const ownerMutation = customMutation(mutation, {
  args: { sessionToken: v.string() },
  input: async (ctx, { sessionToken }) => {
    if (!(await sessionIsValid(ctx, sessionToken, Date.now()))) throw unauthorized();
    return { ctx: {}, args: {} };
  },
});

export const ownerAction = customAction(action, {
  args: { sessionToken: v.string() },
  input: async (ctx, { sessionToken }) => {
    const ok: boolean = await ctx.runQuery(internal.auth.checkSession, { sessionToken });
    if (!ok) throw unauthorized();
    return { ctx: {}, args: {} };
  },
});
