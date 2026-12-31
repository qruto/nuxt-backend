import { DEFAULT_INVITE_PATH } from '../convex/core/constants'
import { definePage } from './define'

/** The page an access link opens (public, kept out of search indexes). It checks the link's token, or a code typed by hand, and sends the person on to sign in. Default `/invite`. */
export default definePage({ key: 'invite', defaultPath: DEFAULT_INVITE_PATH, file: 'invite', auth: false, noindex: true })
