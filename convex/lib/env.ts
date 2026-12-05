/**
 * Typed access to Convex environment variables.
 *
 * `required` throws a readable error naming the missing variable, so a
 * misconfigured deployment fails with a message that can be relayed to the
 * user on Telegram instead of a bare `undefined`.
 */
export class MissingEnvError extends Error {
  constructor(readonly variable: string) {
    super(`Missing environment variable ${variable}. Set it with \`npx convex env set ${variable} …\`.`);
    this.name = "MissingEnvError";
  }
}

export function optionalEnv(name: string): string | null {
  const value = process.env[name];
  return value !== undefined && value.trim() !== "" ? value.trim() : null;
}

export function requiredEnv(name: string): string {
  const value = optionalEnv(name);
  if (value === null) throw new MissingEnvError(name);
  return value;
}

export function siteUrl(): string {
  return requiredEnv("SITE_URL").replace(/\/+$/, "");
}
