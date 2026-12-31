import { DEFAULT_CONNECTED_APPS_PATH } from '../convex/core/constants'
import { definePage } from './define'

/** The AI assistants a person connected, each with a button that ends its access, and the address to connect one more (private, and only in an app whose backend has `agents`). Default `/connected-apps`. */
export default definePage({ key: 'connectedApps', defaultPath: DEFAULT_CONNECTED_APPS_PATH, file: 'connected-apps', auth: true, capability: 'agents' })
