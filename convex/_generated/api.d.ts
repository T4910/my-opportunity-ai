/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as applications from "../applications.js";
import type * as applyWorker from "../applyWorker.js";
import type * as auth from "../auth.js";
import type * as chat from "../chat.js";
import type * as chatWorker from "../chatWorker.js";
import type * as checklist from "../checklist.js";
import type * as checklistWorker from "../checklistWorker.js";
import type * as crons from "../crons.js";
import type * as discovery from "../discovery.js";
import type * as discoveryWorker from "../discoveryWorker.js";
import type * as documentWorker from "../documentWorker.js";
import type * as failures from "../failures.js";
import type * as failuresWorker from "../failuresWorker.js";
import type * as http from "../http.js";
import type * as intakeWorker from "../intakeWorker.js";
import type * as lib_crypto from "../lib/crypto.js";
import type * as lib_env from "../lib/env.js";
import type * as lib_owner from "../lib/owner.js";
import type * as model_apply from "../model/apply.js";
import type * as model_checklist from "../model/checklist.js";
import type * as model_failures from "../model/failures.js";
import type * as model_files from "../model/files.js";
import type * as model_googleForms from "../model/googleForms.js";
import type * as model_lookup from "../model/lookup.js";
import type * as model_memory from "../model/memory.js";
import type * as model_mime from "../model/mime.js";
import type * as model_placeholders from "../model/placeholders.js";
import type * as model_profile from "../model/profile.js";
import type * as model_prompts from "../model/prompts.js";
import type * as model_providers from "../model/providers.js";
import type * as model_reminders from "../model/reminders.js";
import type * as model_research from "../model/research.js";
import type * as model_review from "../model/review.js";
import type * as model_schemas from "../model/schemas.js";
import type * as model_telegram from "../model/telegram.js";
import type * as model_text from "../model/text.js";
import type * as model_unslop from "../model/unslop.js";
import type * as opportunities from "../opportunities.js";
import type * as pageCache from "../pageCache.js";
import type * as pipeline_apply from "../pipeline/apply.js";
import type * as pipeline_chat from "../pipeline/chat.js";
import type * as pipeline_checklist from "../pipeline/checklist.js";
import type * as pipeline_discovery from "../pipeline/discovery.js";
import type * as pipeline_intake from "../pipeline/intake.js";
import type * as pipeline_intakeRun from "../pipeline/intakeRun.js";
import type * as pipeline_readFile from "../pipeline/readFile.js";
import type * as pipeline_review from "../pipeline/review.js";
import type * as pipeline_sources from "../pipeline/sources.js";
import type * as providers from "../providers.js";
import type * as reminders from "../reminders.js";
import type * as remindersWorker from "../remindersWorker.js";
import type * as reviewWorker from "../reviewWorker.js";
import type * as reviews from "../reviews.js";
import type * as runs from "../runs.js";
import type * as services_Gmail from "../services/Gmail.js";
import type * as services_Llm from "../services/Llm.js";
import type * as services_Notifier from "../services/Notifier.js";
import type * as services_Redactor from "../services/Redactor.js";
import type * as services_Store from "../services/Store.js";
import type * as services_Usage from "../services/Usage.js";
import type * as services_Web from "../services/Web.js";
import type * as services_chain from "../services/chain.js";
import type * as services_errors from "../services/errors.js";
import type * as services_runtime from "../services/runtime.js";
import type * as sourceWorker from "../sourceWorker.js";
import type * as telegram from "../telegram.js";
import type * as telegramWorker from "../telegramWorker.js";
import type * as vault from "../vault.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  applications: typeof applications;
  applyWorker: typeof applyWorker;
  auth: typeof auth;
  chat: typeof chat;
  chatWorker: typeof chatWorker;
  checklist: typeof checklist;
  checklistWorker: typeof checklistWorker;
  crons: typeof crons;
  discovery: typeof discovery;
  discoveryWorker: typeof discoveryWorker;
  documentWorker: typeof documentWorker;
  failures: typeof failures;
  failuresWorker: typeof failuresWorker;
  http: typeof http;
  intakeWorker: typeof intakeWorker;
  "lib/crypto": typeof lib_crypto;
  "lib/env": typeof lib_env;
  "lib/owner": typeof lib_owner;
  "model/apply": typeof model_apply;
  "model/checklist": typeof model_checklist;
  "model/failures": typeof model_failures;
  "model/files": typeof model_files;
  "model/googleForms": typeof model_googleForms;
  "model/lookup": typeof model_lookup;
  "model/memory": typeof model_memory;
  "model/mime": typeof model_mime;
  "model/placeholders": typeof model_placeholders;
  "model/profile": typeof model_profile;
  "model/prompts": typeof model_prompts;
  "model/providers": typeof model_providers;
  "model/reminders": typeof model_reminders;
  "model/research": typeof model_research;
  "model/review": typeof model_review;
  "model/schemas": typeof model_schemas;
  "model/telegram": typeof model_telegram;
  "model/text": typeof model_text;
  "model/unslop": typeof model_unslop;
  opportunities: typeof opportunities;
  pageCache: typeof pageCache;
  "pipeline/apply": typeof pipeline_apply;
  "pipeline/chat": typeof pipeline_chat;
  "pipeline/checklist": typeof pipeline_checklist;
  "pipeline/discovery": typeof pipeline_discovery;
  "pipeline/intake": typeof pipeline_intake;
  "pipeline/intakeRun": typeof pipeline_intakeRun;
  "pipeline/readFile": typeof pipeline_readFile;
  "pipeline/review": typeof pipeline_review;
  "pipeline/sources": typeof pipeline_sources;
  providers: typeof providers;
  reminders: typeof reminders;
  remindersWorker: typeof remindersWorker;
  reviewWorker: typeof reviewWorker;
  reviews: typeof reviews;
  runs: typeof runs;
  "services/Gmail": typeof services_Gmail;
  "services/Llm": typeof services_Llm;
  "services/Notifier": typeof services_Notifier;
  "services/Redactor": typeof services_Redactor;
  "services/Store": typeof services_Store;
  "services/Usage": typeof services_Usage;
  "services/Web": typeof services_Web;
  "services/chain": typeof services_chain;
  "services/errors": typeof services_errors;
  "services/runtime": typeof services_runtime;
  sourceWorker: typeof sourceWorker;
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
