import { Link } from "@tanstack/react-router";

export function SettingsNav() {
  return (
    <nav className="flex gap-4 border-b pb-2">
      <Link to="/settings/notifications" className="meta no-underline" activeProps={{ className: "text-foreground" }}>
        notifications
      </Link>
      <Link to="/settings/providers" className="meta no-underline" activeProps={{ className: "text-foreground" }}>
        providers
      </Link>
    </nav>
  );
}
