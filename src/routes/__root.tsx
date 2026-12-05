import { HeadContent, Scripts, createRootRouteWithContext, type ErrorComponentProps } from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import ConvexProvider from "../integrations/convex/provider";
import { AppShell, SignIn } from "#/components/AppShell";
import { isUnauthorized, errorMessage } from "#/lib/convex";
import { setSessionToken } from "#/lib/session";
import { THEME_BOOT_SCRIPT } from "#/lib/theme";
import appCss from "../styles.css?url";

interface RouterContext {
  queryClient: QueryClient;
}

function RootError({ error, reset }: ErrorComponentProps) {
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

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
        {/* Sets data-theme before first paint to avoid a flash of the wrong theme. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body>
        <ConvexProvider>
          <AppShell>{children}</AppShell>
        </ConvexProvider>
        <Scripts />
      </body>
    </html>
  );
}

export const Route = createRootRouteWithContext<RouterContext>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "Opportunitist" },
    ],
    links: [{ rel: "stylesheet", href: appCss }],
  }),
  errorComponent: RootError,
  shellComponent: RootDocument,
});
