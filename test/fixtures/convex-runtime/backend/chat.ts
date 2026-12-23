import { backend } from './backend'
import { knowledge } from './knowledge'

export const { threads, messages, send, remove, reply } = backend.ai.chat({ name: 'helper', billTo: 'app', knowledge })
