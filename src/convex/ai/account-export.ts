import type { FunctionHandle, GenericActionCtx, GenericDataModel } from 'convex/server'
import type { ExportReader } from '../auth/account/export.js'

// What an account export adds for chat and knowledge search: the backend
// component lists the account's threads and the documents it added, each
// with a handle into the app's Agent or RAG component; the export reads
// the messages and the passages through those handles, here in the app,
// page by page to their end.

interface ThreadExportRow { threadId: string, chat: string, owner: string, title: string, updatedAt: number, read: string }
interface DocumentExportRow { id: string, owner: string, title: string, key?: string, status: string, entryId?: string, createdAt: number, read: string }

type ReadCtx = Pick<GenericActionCtx<GenericDataModel>, 'runQuery'>

/** A page as the Agent and the RAG component answer it. */
interface ItemPage<Item> { page: Item[], isDone: boolean, continueCursor: string }

/** A thread's messages, oldest first: who wrote each, its text and when. */
async function threadMessages(ctx: ReadCtx, reader: ExportReader, { threadId, read }: ThreadExportRow) {
  const messages = await reader.all(`chats.${threadId}`, async (paginationOpts) => {
    const listed = await ctx.runQuery(read as FunctionHandle<'query'>, { threadId, order: 'desc', paginationOpts }) as ItemPage<{ _creationTime: number, text?: string, message?: { role?: string }, status?: string }>
    return {
      ...listed,
      page: listed.page
        .filter(message => message.message?.role === 'user' || message.message?.role === 'assistant')
        .map(message => ({ role: message.message!.role, text: message.text ?? '', status: message.status ?? null, at: new Date(message._creationTime).toISOString() })),
    }
  })
  return messages.reverse()
}

/** A document's text, as its passages hold it. */
async function documentText(ctx: ReadCtx, reader: ExportReader, { id, entryId, read }: DocumentExportRow): Promise<string | null> {
  if (!entryId) return null
  const passages = await reader.all(`knowledge.${id}`, async (paginationOpts) => {
    const listed = await ctx.runQuery(read as FunctionHandle<'query'>, { entryId, order: 'asc', paginationOpts }) as ItemPage<{ text: string }>
    return { ...listed, page: listed.page.map(passage => passage.text) }
  })
  return passages.join('\n')
}

/**
 * The export's `chats` and `knowledge`, read in full: each thread with its
 * messages, each document with its text. A thread or document whose
 * component cannot be read keeps its row, with what could not be read
 * left `null`.
 */
export async function expandAiExport(ctx: ReadCtx, reader: ExportReader, data: Record<string, unknown>): Promise<Record<string, unknown>> {
  const chats: unknown[] = []
  for (const thread of (data.chats ?? []) as ThreadExportRow[]) {
    const { read: _read, ...row } = thread
    chats.push({ ...row, messages: await threadMessages(ctx, reader, thread).catch(() => null) })
  }
  const knowledge: unknown[] = []
  for (const document of (data.knowledge ?? []) as DocumentExportRow[]) {
    const { read: _read, ...row } = document
    knowledge.push({ ...row, text: await documentText(ctx, reader, document).catch(() => null) })
  }
  return { chats, knowledge }
}
