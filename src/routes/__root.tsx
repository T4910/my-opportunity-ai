import { HeadContent, Scripts, createRootRouteWithContext } from "@tanstack/react-router";
import type { QueryClient } from "@tanstack/react-query";
import ConvexProvider from "../integrations/convex/provider";
import { AppShell } from "#/components/AppShell";
import { RootError } from "#/components/RootError";
import { THEME_BOOT_SCRIPT } from "#/lib/theme";
import appCss from "../styles.css?url";

interface RouterContext {
  queryClient: QueryClient;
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
    links: [
      { rel: "stylesheet", href: appCss },
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
    ],
  }),
  errorComponent: RootError,
  shellComponent: RootDocument,
});
