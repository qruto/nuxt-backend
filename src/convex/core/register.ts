import type { GenericDataModel } from 'convex/server'
import type { Register } from '../server.js'

/** The app's data model, or the generic one before `Register` names it. */
export type RegisteredDataModel = Register extends { dataModel: infer DM extends GenericDataModel } ? DM : GenericDataModel
