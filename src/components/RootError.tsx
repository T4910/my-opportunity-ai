import type { ErrorComponentProps } from "@tanstack/react-router";
import { useEffect } from "react";
import { SignIn } from "#/components/AppShell";
import { errorMessage, isUnauthorized } from "#/lib/convex";
import { setSessionToken } from "#/lib/session";

/** Route error boundary: an UNAUTHORIZED error (expired session) signs out and shows sign-in. */
export function RootError({ error, reset }: ErrorComponentProps) {
  const unauthorized = isUnauthorized(error);
  useEffect(() => {
    if (unauthorized) setSessionToken(null);
  }, [unauthorized]);
  if (unauthorized) return <SignIn />;
  return (
    <div className="panel mx-auto mt-16 max-w-lg p-6">
      <h1 className="mb-2 font-semibold">Something broke</h1>
      <p className="meta mb-4 break-words">{errorMessage(error)}</p>
      <button type="button" className="text-sm underline" onClick={reset}>
        Try again
      </button>
    </div>
  );
}
