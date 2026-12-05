/**
 * Points the Telegram bot at the Convex webhook.
 *
 *   TELEGRAM_BOT_TOKEN=… TELEGRAM_WEBHOOK_SECRET=… CONVEX_SITE_URL=https://<deployment>.convex.site \
 *     vpx scripts/set-telegram-webhook.ts
 *
 * Use the same TELEGRAM_WEBHOOK_SECRET you set with `npx convex env set`.
 */
const token = process.env.TELEGRAM_BOT_TOKEN;
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
const site = process.env.CONVEX_SITE_URL;

if (!token || !secret || !site) {
  console.error("Set TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET and CONVEX_SITE_URL.");
  process.exit(1);
}

const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    url: `${site.replace(/\/+$/, "")}/telegram`,
    secret_token: secret,
    allowed_updates: ["message", "edited_message", "callback_query"],
    drop_pending_updates: true,
  }),
});
const body = (await response.json()) as { ok: boolean; description?: string };
if (!body.ok) {
  console.error(`Telegram refused: ${body.description ?? response.status}`);
  process.exit(1);
}
console.warn("Webhook set. Send /start to your bot.");

export {};
