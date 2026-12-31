import { DEFAULT_CONNECT_PATH } from '../convex/core/constants'
import { definePage } from './define'

/** Where a person allows an AI assistant or refuses it: the assistant sends them here (private, and only in an app whose backend has `agents`). Default `/connect`. The module writes it into the functions directory's `config.generated.ts`, which the backend names to assistants. */
export default definePage({ key: 'connect', defaultPath: DEFAULT_CONNECT_PATH, file: 'connect', auth: true, unframed: true, capability: 'agents' })
