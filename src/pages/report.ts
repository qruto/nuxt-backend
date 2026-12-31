import { DEFAULT_REPORT_PATH } from '../convex/core/constants'
import { definePage } from './define'

/** The public notice form (DSA Art. 16, the TAKE IT DOWN Act's removal request), open to people without an account. A statement of reasons' appeal link opens it too (`#appeal=<token>`). Default `/report`. */
export default definePage({ key: 'report', defaultPath: DEFAULT_REPORT_PATH, file: 'report', auth: false })
