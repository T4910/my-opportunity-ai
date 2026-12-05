import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { setSessionToken } from "#/lib/session";

/** Google sign-in lands here with `#token=…&returnTo=…` (or `#error=…`). */
function AuthCallback() {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    // Drop the fragment so the token does not stay in history.
    window.history.replaceState(null, "", window.location.pathname);
    const failure = params.get("error");
    const token = params.get("token");
    if (failure || !token) {
      setError(failure ?? "Sign-in did not return a session.");
      return;
    }
    setSessionToken(token);
    const returnTo = params.get("returnTo") ?? "/";
    const safe = returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : "/";
    void navigate({ href: safe, replace: true });
  }, [navigate]);

  return <p className="meta py-16 text-center">{error ?? "signing in…"}</p>;
}

export const Route = createFileRoute("/auth/callback")({
  component: AuthCallback,
});
