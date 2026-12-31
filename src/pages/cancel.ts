import { DEFAULT_CANCEL_PATH } from '../convex/core/constants'
import { definePage } from './define'

/** The cancellation form German consumer law asks for (§ 312k BGB), open without signing in: link it from every page as "Verträge hier kündigen". Default `/cancel`, in an app that sets `billing.lifecycle.cancelPage`. */
export default definePage({ key: 'cancel', defaultPath: DEFAULT_CANCEL_PATH, file: 'cancel', capability: 'cancelPage', auth: false })
