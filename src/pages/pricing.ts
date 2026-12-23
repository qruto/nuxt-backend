import { DEFAULT_PRICING_PATH } from '../convex/core/constants'
import { definePage } from './define'

/** The pricing page (public). Default `/pricing`, in an app with billing. */
export default definePage({ key: 'pricing', defaultPath: DEFAULT_PRICING_PATH, file: 'pricing', capability: 'billing', auth: false })
