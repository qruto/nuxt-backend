import { components } from '../_generated/api.js'
import { forwardMutation, forwardQuery } from '../forward.js'

// What `WorkflowManager` (@convex-dev/workflow) calls on its component: the journal a run replays.

const { journal } = components.workflow

export const load = forwardQuery(journal.load)
export const startSteps = forwardMutation(journal.startSteps)
