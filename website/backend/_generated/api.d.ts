/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as activation from "../activation.js";
import type * as backend from "../backend.js";
import type * as counter from "../counter.js";
import type * as crons from "../crons.js";
import type * as demo from "../demo.js";
import type * as helper from "../helper.js";
import type * as http from "../http.js";
import type * as jobs from "../jobs.js";
import type * as library from "../library.js";
import type * as members from "../members.js";
import type * as personas from "../personas.js";
import type * as presence from "../presence.js";
import type * as routes from "../routes.js";
import type * as script from "../script.js";
import type * as strips from "../strips.js";
import type * as tryLocal from "../tryLocal.js";
import type * as tryModels from "../tryModels.js";
import type * as votes from "../votes.js";
import type * as writersRoom from "../writersRoom.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  activation: typeof activation;
  backend: typeof backend;
  counter: typeof counter;
  crons: typeof crons;
  demo: typeof demo;
  helper: typeof helper;
  http: typeof http;
  jobs: typeof jobs;
  library: typeof library;
  members: typeof members;
  personas: typeof personas;
  presence: typeof presence;
  routes: typeof routes;
  script: typeof script;
  strips: typeof strips;
  tryLocal: typeof tryLocal;
  tryModels: typeof tryModels;
  votes: typeof votes;
  writersRoom: typeof writersRoom;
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

export declare const components: {
  backend: import("nuxt-backend/_generated/component.js").ComponentApi<"backend">;
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
  workflow: import("@convex-dev/workflow/_generated/component.js").ComponentApi<"workflow">;
  workpool: import("@convex-dev/workpool/_generated/component.js").ComponentApi<"workpool">;
  presence: import("@convex-dev/presence/_generated/component.js").ComponentApi<"presence">;
  shardedCounter: import("@convex-dev/sharded-counter/_generated/component.js").ComponentApi<"shardedCounter">;
  agent: import("@convex-dev/agent/_generated/component.js").ComponentApi<"agent">;
  rag: import("@convex-dev/rag/_generated/component.js").ComponentApi<"rag">;
  persistentTextStreaming: import("@convex-dev/persistent-text-streaming/_generated/component.js").ComponentApi<"persistentTextStreaming">;
};
