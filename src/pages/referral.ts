import { DEFAULT_REFERRAL_PATH } from '../convex/core/constants'
import { definePage } from './define'

/** Where a referral link lands (`/r/<code>`; public, kept out of search indexes): it says who invited the visitor and what they get, and signing up there claims the referral. Default `/r/:code`, in an app with billing. */
export default definePage({ key: 'referral', defaultPath: DEFAULT_REFERRAL_PATH, file: 'referral', capability: 'billing', auth: false, noindex: true })
