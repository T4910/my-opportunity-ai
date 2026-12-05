# Opportunitist

A personal assistant that researches opportunities (jobs, internships, Masters/PhD
places, scholarships, fellowships) you forward to it, scores your chances, drafts
applications into Gmail and reminds you before deadlines. Telegram bot + a small
web app, on free tiers.

- Design and decisions: [docs/DESIGN.md](docs/DESIGN.md)
- Terms: [docs/GLOSSARY.md](docs/GLOSSARY.md)

## Stack

TanStack Start (web, on Vercel) · Convex (database, files, crons, webhooks) ·
TanStack AI (models) · Effect v4 (services inside Convex actions) · grammY
(Telegram) · Vite+ (`vp dev`, `vp check`, `vp test`).

## Local development

```bash
pnpm install
pnpm dev:convex   # Convex dev deployment (first run asks you to log in / create a project)
pnpm dev          # web app on http://localhost:3000
pnpm test         # unit + Convex tests; no network, no model calls
pnpm check        # format, lint (Oxlint + TanStack rules), types
```

For a throwaway local backend with no Convex account:
`CONVEX_AGENT_MODE=anonymous npx convex dev`.

## Configuration

Fill in `.env.local` (copy `.env.example` if it's missing; each variable has a
note on where to get it), then copy the backend values to Convex in one go with
`pnpm env:push` (add `-- --prod` for production). Empty lines are skipped. The
variables are:

| Variable                                                                                      | Notes                                                                |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `SITE_URL`                                                                                    | Where the web app is served, e.g. `https://opportunitist.vercel.app` |
| `OWNER_EMAIL`                                                                                 | The only Google account allowed to sign in                           |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                                                    | See "Google sign-in" below                                           |
| `ENCRYPTION_KEY`                                                                              | `openssl rand -base64 32`                                            |
| `TELEGRAM_BOT_TOKEN`                                                                          | From @BotFather                                                      |
| `TELEGRAM_WEBHOOK_SECRET`                                                                     | Any random string, e.g. `openssl rand -hex 24`                       |
| `TELEGRAM_OWNER_CHAT_ID`                                                                      | Your numeric chat id (message @userinfobot)                          |
| `GEMINI_API_KEY`, `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` | Any subset; unset providers are skipped                              |
| `TAVILY_API_KEY`, `JINA_API_KEY`, `FIRECRAWL_API_KEY`                                         | Any subset; Jina works keyless at low volume                         |

The web app needs `VITE_CONVEX_URL` and `VITE_CONVEX_SITE_URL` (written to
`.env.local` by `convex dev`; set them in Vercel for production).

### Google sign-in

1. In Google Cloud Console create a project, enable the **Gmail API**, and set the
   OAuth consent screen's user type to **Personal** (only your account can sign in).
   If Personal refuses the `gmail.compose` scope, publish the app as
   _In production_ without verification instead (a one-time warning screen, and
   refresh tokens do not expire after 7 days).
2. Create an OAuth client of type _Web application_ with the redirect URI
   `https://<deployment>.convex.site/auth/google/callback`.

### Telegram

```bash
TELEGRAM_BOT_TOKEN=… TELEGRAM_WEBHOOK_SECRET=… CONVEX_SITE_URL=https://<deployment>.convex.site \
  vpx scripts/set-telegram-webhook.ts
```

## Deploying

Vercel build command: `npx convex deploy --cmd 'pnpm build'` with
`CONVEX_DEPLOY_KEY` set in Vercel.
