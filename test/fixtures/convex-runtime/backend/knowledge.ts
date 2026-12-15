import { backend } from './backend'
import { DIMENSION, embedding } from './models'

export const knowledge = backend.ai.knowledge({ model: embedding, dimension: DIMENSION, meter: false })
export const { documents, add, embed, search, remove } = knowledge.api
