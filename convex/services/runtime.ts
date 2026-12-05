/**
 * Builds the Effect layer for one Convex action and runs a program with it.
 * Services are cheap to construct, so a fresh layer per action keeps each
 * action's ctx (runQuery/runMutation) correctly scoped.
 */
import { Cause, Effect, Exit, Layer } from "effect";
import type { ActionCtx } from "../_generated/server";
import { IntakeRepo } from "../pipeline/intake";
import { Llm, LlmClient } from "./Llm";
import { Notifier } from "./Notifier";
import { Store } from "./Store";
import { Web } from "./Web";

export type AppServices = Store | Llm | Web | Notifier | IntakeRepo;

export function appLayer(ctx: ActionCtx): Layer.Layer<AppServices> {
  const store = Store.fromActionCtx(ctx);
  const llm = Llm.layer.pipe(Layer.provide(LlmClient.live), Layer.provide(store));
  const web = Web.layer.pipe(Layer.provide(store));
  return Layer.mergeAll(store, llm, web, Notifier.telegram, IntakeRepo.fromActionCtx(ctx));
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
