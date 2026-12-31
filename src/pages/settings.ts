import { DEFAULT_SETTINGS_PATH } from '../convex/core/constants'
import { definePage } from './define'

/** Workspace, plan and credit settings, and the workspace's activity for whoever may read it (private). Default `/settings`. */
export default definePage({ key: 'settings', defaultPath: DEFAULT_SETTINGS_PATH, file: 'settings', auth: true })
