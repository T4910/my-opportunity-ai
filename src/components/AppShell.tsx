import { Link, useRouterState } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "../../convex/_generated/api";
import { useOwnerMutation, useOwnerQuery } from "#/lib/convex";
import { setSessionToken, signInUrl, useSessionToken } from "#/lib/session";
import { currentTheme, setTheme, type Theme } from "#/lib/theme";
import { Button } from "#/components/ui/button";
import { cn } from "#/lib/utils";

const NAV = [
  { to: "/", label: "Inbox" },
  { to: "/opportunities", label: "Opportunities" },
  { to: "/checklist", label: "Checklist" },
  { to: "/chat", label: "Chat" },
  { to: "/profile", label: "Profile" },
  { to: "/settings/notifications", label: "Settings" },
] as const;

function ThemeToggle() {
  const [theme, setLocal] = useState<Theme | null>(null);
  useEffect(() => {
    setLocal(currentTheme());
  }, []);
  if (!theme) return <span className="w-14" />;
  const next = theme === "dark" ? "light" : "dark";
  return (
    <button
      type="button"
      className="meta hover:text-foreground"
      onClick={() => {
        setTheme(next);
        setLocal(next);
      }}
    >
      theme: {theme}
    </button>
  );
}

function SignOut() {
  const token = useSessionToken();
  const signOut = useOwnerMutation(api.auth.signOut);
  const me = useOwnerQuery(api.auth.me, {});
  if (!token) return null;
  return (
    <button
      type="button"
      className="meta hover:text-foreground"
      title={me?.email}
      onClick={() => void signOut({ token }).finally(() => setSessionToken(null))}
    >
      sign out
    </button>
  );
}

export function SignIn() {
  const location = useRouterState({ select: (s) => s.location.href });
  return (
    <div className="mx-auto mt-24 max-w-sm panel p-6 text-center">
      <h1 className="mb-2 text-lg font-semibold">Opportunitist</h1>
      <p className="mb-6 text-sm text-muted-foreground">Sign in with the owner's Google account.</p>
      <Button asChild className="w-full">
        <a href={signInUrl(location)}>Continue with Google</a>
      </Button>
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const token = useSessionToken();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    setHydrated(true);
  }, []);
  const isAuthRoute = pathname.startsWith("/auth/");
  // The chat fills the screen and scrolls inside itself.
  const fullHeight = pathname === "/chat";

  return (
    <div className={cn("mx-auto flex max-w-5xl flex-col px-4", fullHeight ? "h-dvh" : "min-h-screen")}>
      <header className="flex flex-wrap items-center justify-between gap-3 border-b py-4">
        <Link to="/" className="flex items-center gap-2 font-mono text-sm font-medium tracking-tight no-underline">
          <img src="/favicon.svg" alt="" className="size-6" />
          opportunitist
        </Link>
        <nav className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
          {token &&
            NAV.map((item) => (
              <Link
                key={item.to}
                to={item.to}
                className="text-muted-foreground no-underline hover:text-foreground"
                activeProps={{ className: "text-foreground underline" }}
                activeOptions={{ exact: item.to === "/" }}
              >
                {item.label}
              </Link>
            ))}
        </nav>
      </header>
      <main className={cn("flex-1 py-6", fullHeight && "flex min-h-0 flex-col")}>
        {!hydrated ? null : token || isAuthRoute ? children : <SignIn />}
      </main>
      {pathname === "/" && (
        <footer className="flex items-center justify-center gap-4 border-t py-4">
          <ThemeToggle />
          <SignOut />
        </footer>
      )}
    </div>
  );
}
