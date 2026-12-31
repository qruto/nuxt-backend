import { components } from '../_generated/api.js'
import { forwardMutation, forwardQuery } from '../forward.js'

// What `WorkflowManager` (@convex-dev/workflow) calls on its component: the runs themselves.

const { workflow } = components.workflow

export const cancel = forwardMutation(workflow.cancel)
export const cleanup = forwardMutation(workflow.cleanup)
export const complete = forwardMutation(workflow.complete)
export const create = forwardMutation(workflow.create)
export const getStatus = forwardQuery(workflow.getStatus)
export const list = forwardQuery(workflow.list)
export const listByName = forwardQuery(workflow.listByName)
export const listSteps = forwardQuery(workflow.listSteps)
export const restart = forwardMutation(workflow.restart)
