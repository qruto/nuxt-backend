import { DEFAULT_LOGIN_PATH } from '../convex/core/constants'
import { definePage } from './define'

/** The sign-in page (public, kept out of search indexes), and where the page guard sends a signed-out visitor. Default `/login`. */
export default definePage({ key: 'login', defaultPath: DEFAULT_LOGIN_PATH, file: 'login', auth: false, noindex: true })
