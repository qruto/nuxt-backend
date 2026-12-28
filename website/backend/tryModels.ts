import type { LanguageModel } from 'ai'
import { env } from './_generated/server'
import { localDeploymentRefusal } from './personas'

/**
 * Drawing in the try kit (`pnpm try`) with no AI gateway key: models that
 * write three prepared captions and draw three prepared pictures, a second or
 * two each, so a strip still waits in line, shows its progress, charges its
 * credits and announces itself. Everything around the call is Panels' own.
 *
 * They answer in the place the package keeps for a test's models
 * (`nuxt-backend.testDoubles`), which a call reaches only once no gateway
 * can serve it: with a key on the deployment, the real models draw. They
 * answer on the kit's local deployment alone (`localDeploymentRefusal`);
 * anywhere else a model with no key is refused, as it is without this file.
 *
 * The site's own file, like personas.ts: Panels, the template, has no such
 * models. scripts/sync-panels.mjs adds the import to the site's jobs.ts.
 */

type Model = Extract<LanguageModel, { specificationVersion: 'v4' }>
type Prompt = Parameters<Model['doGenerate']>[0]['prompt']

/** The second and the third caption of every strip; the first is its idea. */
const CAPTIONS = ['Then it gets complicated.', 'It all works out in the end.']

/** The pictures, one per caption: the kit's fixture panels (scripts/try/fixtures), as base64 PNG. */
export const PICTURES = [
  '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',
]

/** How long a call takes, in milliseconds: long enough to watch the strip's progress. */
const CALL_MS = 2_000

/** The text a prompt ends with: what follows its first `: `, an idea or a caption (strips.ts writes both prompts that way). */
function subjectOf(prompt: Prompt): string {
  const text = prompt.flatMap(message => typeof message.content === 'string' ? [message.content] : message.content.flatMap(part => 'text' in part ? [part.text] : [])).join(' ')
  return text.slice(text.indexOf(': ') + 2)
}

/** What a model answers: a picture for the one that draws, `safe` for the one that checks a photo, the captions for the one that writes. */
function answerOf(id: string, prompt: Prompt): Awaited<ReturnType<Model['doGenerate']>>['content'] {
  if (id.includes('llama-guard')) return [{ type: 'text', text: 'safe' }]
  const subject = subjectOf(prompt)
  if (!id.includes('image')) return [{ type: 'text', text: [subject, ...CAPTIONS].join('\n') }]
  const picture = PICTURES[CAPTIONS.indexOf(subject) + 1]!
  return [{ type: 'file', mediaType: 'image/png', data: { type: 'data', data: Uint8Array.from(atob(picture), char => char.charCodeAt(0)) } }]
}

/** The prepared model for an id, or nothing anywhere but the kit's local deployment. */
export function preparedModel(id: string, vars: Readonly<Record<string, string | undefined>> = env): Model | undefined {
  if (localDeploymentRefusal(vars)) return undefined
  return {
    specificationVersion: 'v4',
    provider: 'pnpm-try',
    modelId: id,
    supportedUrls: { '*/*': [/.*/] },
    doGenerate: async ({ prompt }) => {
      await new Promise(done => setTimeout(done, CALL_MS))
      return {
        content: answerOf(id, prompt),
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: { inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 0, text: 0, reasoning: 0 } },
        // Nothing was spent, and the Costs tab says so.
        providerMetadata: { gateway: { cost: '0' } },
        warnings: [],
      }
    },
    doStream: () => { throw new Error('The try kit\'s prepared models answer whole, never as a stream.') },
  }
}

const DOUBLES = Symbol.for('nuxt-backend.testDoubles')
const shared = globalThis as Record<symbol, unknown>
shared[DOUBLES] = { model: preparedModel, ...shared[DOUBLES] as object | undefined }
