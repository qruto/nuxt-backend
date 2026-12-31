import { DEFAULT_JOIN_PATH } from '../convex/core/constants'
import { definePage } from './define'

/** Where a workspace's invite link lands (public, kept out of search indexes): it says which workspace the link leads to, sends a signed-out person to sign in, and joins on a press. Default `/join`. */
export default definePage({ key: 'join', defaultPath: DEFAULT_JOIN_PATH, file: 'join', auth: false, noindex: true })
