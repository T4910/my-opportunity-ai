import { Link } from "@tanstack/react-router";

export function SettingsNav() {
  return (
    <nav className="flex flex-wrap gap-x-4 border-b pb-2">
      <Link to="/settings/notifications" className="meta no-underline" activeProps={{ className: "text-foreground" }}>
        notifications
      </Link>
      <Link to="/settings/providers" className="meta no-underline" activeProps={{ className: "text-foreground" }}>
        providers
      </Link>
      <Link to="/settings/discovery" className="meta no-underline" activeProps={{ className: "text-foreground" }}>
        discovery
      </Link>
      <Link to="/settings/failures" className="meta no-underline" activeProps={{ className: "text-foreground" }}>
        failures
      </Link>
    </nav>
  );
}
