/**
 * Builds the Effect layer for one Convex action and runs a program with it.
 * Services are cheap to construct, so a fresh layer per action keeps each
 * action's ctx (runQuery/runMutation) correctly scoped.
 */
import { Cause, Effect, Exit, Layer } from "effect";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { decryptString } from "../lib/crypto";
import { requiredEnv } from "../lib/env";
import { ApplyRepo } from "../pipeline/apply";
import { ChatRepo } from "../pipeline/chat";
import { IntakeRepo } from "../pipeline/intake";
import { Gmail } from "./Gmail";
import { Redactor } from "./Redactor";
import { Llm, LlmClient } from "./Llm";
import { Notifier } from "./Notifier";
import { Store } from "./Store";
import { Web } from "./Web";

export type AppServices = Store | Llm | Web | Notifier | Gmail | IntakeRepo | ApplyRepo | ChatRepo;

function gmailLayer(ctx: ActionCtx): Layer.Layer<Gmail> {
  return Gmail.live(async () => {
    const encrypted: string | null = await ctx.runQuery(internal.auth.gmailToken, {});
    if (!encrypted) return null;
    return {
      refreshToken: await decryptString(encrypted, requiredEnv("ENCRYPTION_KEY")),
      clientId: requiredEnv("GOOGLE_CLIENT_ID"),
      clientSecret: requiredEnv("GOOGLE_CLIENT_SECRET"),
    };
  });
}

export function appLayer(ctx: ActionCtx): Layer.Layer<AppServices> {
  const store = Store.fromActionCtx(ctx);
  const redactor = Redactor.fromActionCtx(ctx);
  const llm = Llm.layer.pipe(Layer.provide(LlmClient.live), Layer.provide(store), Layer.provide(redactor));
  const notifier = Notifier.telegram.pipe(Layer.provide(redactor));
  const web = Web.layer.pipe(Layer.provide(store));
  return Layer.mergeAll(
    store,
    llm,
    web,
    notifier,
    gmailLayer(ctx),
    IntakeRepo.fromActionCtx(ctx),
    ApplyRepo.fromActionCtx(ctx),
    ChatRepo.fromActionCtx(ctx),
  );
}

/** Runs the program; failures and defects reject with a readable Error. */
export async function runApp<A, E extends { message: string }>(
  ctx: ActionCtx,
  program: Effect.Effect<A, E, AppServices>,
): Promise<A> {
  const exit = await Effect.runPromiseExit(program.pipe(Effect.provide(appLayer(ctx))));
  if (Exit.isSuccess(exit)) return exit.value;
  const error = Cause.squash(exit.cause);
  throw error instanceof Error ? error : new Error(Cause.pretty(exit.cause));
}
