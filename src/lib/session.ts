/**
 * The owner's session token, kept in localStorage.
 *
 * Convex issues it after Google sign-in (convex/auth.ts) and every owner-only
 * function takes it as `sessionToken`. On the server there is no token, so
 * pages render their signed-out/loading state and fill in after hydration.
 */
import { useSyncExternalStore } from "react";

const KEY = "opportunitist.session";
const listeners = new Set<() => void>();
// Fallback when localStorage is blocked.
let memory: string | null = null;

function read(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function setSessionToken(token: string | null) {
  try {
    if (token) window.localStorage.setItem(KEY, token);
    else window.localStorage.removeItem(KEY);
  } catch {
    // Storage blocked (private mode): the session lasts for this page only.
  }
  memory = token;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => event.key === KEY && listener();
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useSessionToken(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => read() ?? memory,
    () => null,
  );
}

export function signInUrl(returnTo: string): string {
  const site = import.meta.env.VITE_CONVEX_SITE_URL as string | undefined;
  if (!site) return "#missing-VITE_CONVEX_SITE_URL";
  return `${site.replace(/\/+$/, "")}/auth/google/start?returnTo=${encodeURIComponent(returnTo)}`;
}
