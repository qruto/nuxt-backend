import { componentsGeneric } from 'convex/server'
import { setupPresence } from 'nuxt-backend/data'

export const { list, heartbeat, disconnect } = setupPresence(componentsGeneric() as never)
