import { components } from '../_generated/api.js'
import { forwardMutation } from '../forward.js'

// What `WorkflowManager` (@convex-dev/workflow) calls on its component: the events a workflow waits for.

const { event } = components.workflow

export const create = forwardMutation(event.create)
export const send = forwardMutation(event.send)
