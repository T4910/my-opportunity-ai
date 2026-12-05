/**
 * Hooks for owner-only Convex functions: they add the session token and turn
 * an UNAUTHORIZED error into a sign-out.
 */
import { useAction, useConvex, useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import type { FunctionArgs, FunctionReference, FunctionReturnType } from "convex/server";
import { useCallback } from "react";
import { setSessionToken, useSessionToken } from "./session";

type WithSession = { sessionToken: string };
type OwnerArgs<F extends FunctionReference<"query" | "mutation" | "action">> = Omit<FunctionArgs<F>, "sessionToken">;

export function isUnauthorized(error: unknown): boolean {
  return error instanceof ConvexError && (error.data as { code?: string } | undefined)?.code === "UNAUTHORIZED";
}

export function useOwnerQuery<F extends FunctionReference<"query", "public", WithSession>>(
  fn: F,
  args: OwnerArgs<F> | "skip",
): FunctionReturnType<F> | undefined {
  const sessionToken = useSessionToken();
  const queryArgs = sessionToken && args !== "skip" ? ({ ...args, sessionToken } as FunctionArgs<F>) : "skip";
  // useQuery's rest-args typing cannot follow the generic F; the cast is safe
  // because queryArgs is FunctionArgs<F> or "skip".
  return useQuery(fn, queryArgs as never);
}

function useGuarded<F extends FunctionReference<"query" | "mutation" | "action", "public", WithSession>>(
  run: (args: FunctionArgs<F>) => Promise<FunctionReturnType<F>>,
) {
  const sessionToken = useSessionToken();
  return useCallback(
    async (args: OwnerArgs<F>): Promise<FunctionReturnType<F>> => {
      if (!sessionToken) throw new Error("Signed out");
      try {
        return await run({ ...args, sessionToken } as FunctionArgs<F>);
      } catch (error) {
        if (isUnauthorized(error)) setSessionToken(null);
        throw error;
      }
    },
    [run, sessionToken],
  );
}

export function useOwnerMutation<F extends FunctionReference<"mutation", "public", WithSession>>(fn: F) {
  return useGuarded<F>(useMutation(fn) as never);
}

export function useOwnerAction<F extends FunctionReference<"action", "public", WithSession>>(fn: F) {
  return useGuarded<F>(useAction(fn) as never);
}

/** Runs an owner query once (no subscription), e.g. to build a download. */
export function useOwnerQueryOnce<F extends FunctionReference<"query", "public", WithSession>>(fn: F) {
  const convex = useConvex();
  // Same cast as useOwnerQuery: query()'s rest-args typing cannot follow the generic F.
  const run = useCallback((args: FunctionArgs<F>) => convex.query(fn, args as never), [convex, fn]);
  return useGuarded<F>(run as never);
}

export function errorMessage(error: unknown): string {
  if (error instanceof ConvexError) {
    const data = error.data as { message?: string } | string;
    return typeof data === "string" ? data : (data.message ?? "Something went wrong");
  }
  if (error instanceof Error) return error.message.replace(/^\[CONVEX [^\]]+\]\s*/, "").split("\n")[0] ?? error.message;
  return String(error);
}
