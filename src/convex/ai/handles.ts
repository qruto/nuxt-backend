import { createFunctionHandle, type FunctionReference } from 'convex/server'

// The handles a chat's and a knowledge document's row keep. The backend
// component deletes an erased account's threads and passages, and lists them
// for an export, in components mounted beside it, which it can reach only so.

/** A function a handle is made of: what it takes is for whoever calls it. */
type Reference = FunctionReference<'query' | 'mutation' | 'action', 'internal'>

/** What a chat's row reaches its messages by, in the Agent component. */
export interface ThreadSource {
  threads: { deleteAllForThreadIdAsync: Reference }
  messages: { listMessagesByThreadId: Reference }
}

/** What a document's row reaches its passages and its workspace's namespace by, in the RAG component. */
export interface DocumentSource {
  entries: { deleteAsync: Reference }
  chunks: { list: Reference }
  namespaces: { listNamespaceVersions: Reference, deleteNamespaceSync: Reference }
}

/** The handles of a chat's row. */
export const threadHandles = async (agent: ThreadSource) => ({
  remove: await createFunctionHandle(agent.threads.deleteAllForThreadIdAsync) as string,
  read: await createFunctionHandle(agent.messages.listMessagesByThreadId) as string,
})

/** The handles of a document's row. */
export const documentHandles = async (rag: DocumentSource) => ({
  remove: await createFunctionHandle(rag.entries.deleteAsync) as string,
  read: await createFunctionHandle(rag.chunks.list) as string,
  namespaces: await createFunctionHandle(rag.namespaces.listNamespaceVersions) as string,
  removeNamespace: await createFunctionHandle(rag.namespaces.deleteNamespaceSync) as string,
})
