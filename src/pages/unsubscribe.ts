import { DEFAULT_UNSUBSCRIBE_PATH } from '../convex/core/constants'
import { definePage } from './define'

/** The page a topic email's unsubscribe link or a double opt-in's confirmation link opens (public, kept out of search indexes and caches). One press leaves the topic, or confirms it. Default `/unsubscribe`. */
export default definePage({ key: 'unsubscribe', defaultPath: DEFAULT_UNSUBSCRIBE_PATH, file: 'unsubscribe', auth: false, noindex: true, uncached: true })
