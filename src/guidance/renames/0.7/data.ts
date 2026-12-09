import type { Rename } from '../index'
import { CONVEX_FLOOR } from './sections'

const WORKFLOW_PAGES = 'the workflow component 0.5 pages with Convex\'s own pagination: a cursor kept from before the upgrade is no longer valid, and a query that paginates anything else cannot call it'

/** 0.7.0's renames of the data layer: tables, queries, pagination and the bundled components' functions. */
export const DATA_RENAMES: readonly Rename[] = [
  { release: '0.7.0', from: 'workflow.list', to: 'workflow.list', change: 'reshaped', section: CONVEX_FLOOR, note: WORKFLOW_PAGES },
  { release: '0.7.0', from: 'listByName', to: 'listByName', change: 'reshaped', section: CONVEX_FLOOR, note: WORKFLOW_PAGES },
  { release: '0.7.0', from: 'listSteps', to: 'listSteps', change: 'reshaped', section: CONVEX_FLOOR, note: WORKFLOW_PAGES },
]
