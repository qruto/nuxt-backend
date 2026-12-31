import { DEFAULT_WAITLIST_PATH } from '../convex/core/constants'
import { definePage } from './define'

/** The waitlist (public, kept out of search indexes), where a person joins in early access and sees their place in line. The place is read from the signed token in a status link's fragment. The page follows the launch phase. Default `/waitlist`. */
export default definePage({ key: 'waitlist', defaultPath: DEFAULT_WAITLIST_PATH, file: 'waitlist', auth: false, noindex: true })
