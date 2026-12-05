/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as auth from "../auth.js";
import type * as http from "../http.js";
import type * as intakeWorker from "../intakeWorker.js";
import type * as lib_crypto from "../lib/crypto.js";
import type * as lib_env from "../lib/env.js";
import type * as lib_owner from "../lib/owner.js";
import type * as model_profile from "../model/profile.js";
import type * as model_prompts from "../model/prompts.js";
import type * as model_providers from "../model/providers.js";
import type * as model_research from "../model/research.js";
import type * as model_schemas from "../model/schemas.js";
import type * as model_telegram from "../model/telegram.js";
import type * as model_text from "../model/text.js";
import type * as opportunities from "../opportunities.js";
import type * as pageCache from "../pageCache.js";
import type * as pipeline_intake from "../pipeline/intake.js";
import type * as pipeline_intakeRun from "../pipeline/intakeRun.js";
import type * as providers from "../providers.js";
import type * as runs from "../runs.js";
import type * as services_Llm from "../services/Llm.js";
import type * as services_Notifier from "../services/Notifier.js";
import type * as services_Store from "../services/Store.js";
import type * as services_Web from "../services/Web.js";
import type * as services_chain from "../services/chain.js";
import type * as services_errors from "../services/errors.js";
import type * as services_runtime from "../services/runtime.js";
import type * as telegram from "../telegram.js";
import type * as telegramWorker from "../telegramWorker.js";
import type * as vault from "../vault.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  http: typeof http;
  intakeWorker: typeof intakeWorker;
  "lib/crypto": typeof lib_crypto;
  "lib/env": typeof lib_env;
  "lib/owner": typeof lib_owner;
  "model/profile": typeof model_profile;
  "model/prompts": typeof model_prompts;
  "model/providers": typeof model_providers;
  "model/research": typeof model_research;
  "model/schemas": typeof model_schemas;
  "model/telegram": typeof model_telegram;
  "model/text": typeof model_text;
  opportunities: typeof opportunities;
  pageCache: typeof pageCache;
  "pipeline/intake": typeof pipeline_intake;
  "pipeline/intakeRun": typeof pipeline_intakeRun;
  providers: typeof providers;
  runs: typeof runs;
  "services/Llm": typeof services_Llm;
  "services/Notifier": typeof services_Notifier;
  "services/Store": typeof services_Store;
  "services/Web": typeof services_Web;
  "services/chain": typeof services_chain;
  "services/errors": typeof services_errors;
  "services/runtime": typeof services_runtime;
  telegram: typeof telegram;
  telegramWorker: typeof telegramWorker;
  vault: typeof vault;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
