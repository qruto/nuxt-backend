/**
 * The rails for selling metered AI features — `nuxt-backend/ai`: wrap any
 * Convex action so it is rate-limited, prepaid-credit-metered (reserve → run →
 * settle — a failed run consumes nothing), and optionally token-streamed to
 * the browser with the text persisted server-side (reload mid-stream and it
 * continues).
 *
 * Models are named as `provider/model` ids and called through the AI SDK (an
 * optional peer: install `ai` to call one), each call charged at the cost
 * the gateway reports. An id goes through the gateways `defineBackend({ ai: { gateway } })`
 * names, in order: by default the Convex AI Gateway first, on Convex Cloud
 * with a paid plan (install `@convex-dev/ai-sdk-provider`), then the Vercel
 * AI Gateway with `AI_GATEWAY_API_KEY`. When none answers, a call is refused,
 * saying why.
 *
 * Composes the billing spend reservation (the billing domain), the rate limiter,
 * and the upstream persistent-text-streaming component — usage recording IS
 * the provider event, so per-customer usage shows up in the provider's own
 * portal and dashboard with no extra tables here.
 *
 * Experimental: the metering model (reserve/settle over provider meter
 * events) is the newest part of the package and may change shape in a minor
 * release; `useAiStream` on the Vue side is experimental with it.
 *
 * @module
 */
// The entry only re-exports: the public types live in ai/config.ts and
// ai/pricing.ts, the AI domain in ai/setup.ts. TypeDoc lists a page's symbols by
// declaring file, then position, and the entry sorts before every file under
// `ai/` — so the entry declares nothing itself, and those files are named to
// sort in the order the API reference has always listed them in.
export type {
  AiRateLimiter,
  AiComponents,
  CreditsBalanceEvent,
  AiModel,
  ModelStatus,
  MeteredCost,
  MeteredContext,
  MeteredActionOptions,
  MeteredStreamOptions,
  AdminCosts,
} from './config.js'
export { type TokenPriceTable, type TokenUsage, priceTokens } from './pricing.js'
export type { StoreImageOptions } from './provenance/index.js'
export type { Chat, ChatOptions, ChatMessage, ChatThread } from './chat.js'
export type { AiEmbeddingModel } from './embeddings.js'
export type { Knowledge, KnowledgeApi, KnowledgeOptions, KnowledgeDocument, KnowledgePassage } from './knowledge.js'
export { setupAi } from './setup.js'
export type { ModerationOptions, ModerationFlag, ModerationInput, ModerationStatement, Moderation } from './moderation.js'
export { arachnidShield, azureContentSafety, openaiModeration } from './moderation-providers.js'
export type { AzureContentSafetyOptions, KnownAbuseProvider, ModerationProvider, ProviderEnv } from './moderation-providers.js'
export { DEFAULT_THRESHOLDS, MODERATION_CATEGORIES } from './moderation-taxonomy.js'
export type { ModerationCategory } from './moderation-taxonomy.js'
export type {
  AdminJob,
  CancelOptions,
  JobQueueOptions,
  EnqueueOptions,
  JobContext,
  JobDefinition,
  JobChargeOptions,
  JobEnd,
  JobQueue,
  JobQueueApi,
  JobStepContext,
  JobStepDefinition,
  Job,
  OnJobEnd,
  StepResult,
} from './jobs/api.js'
export { defineJobQueue, vJobEnd } from './jobs/api.js'
export { retryable } from './job-errors.js'
export type { AiImageModel } from './images.js'
