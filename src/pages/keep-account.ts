import { DEFAULT_KEEP_ACCOUNT_PATH } from '../convex/core/constants'
import { definePage } from './define'

/** The page the "keep my account" link of a scheduled deletion opens (public, kept out of search indexes). Default `/account/keep`. The module writes it into the functions directory's `config.generated.ts`, which the deletion email links from. */
export default definePage({ key: 'keepAccount', defaultPath: DEFAULT_KEEP_ACCOUNT_PATH, file: 'keep-account', auth: false, noindex: true, uncached: true })
