import { domainMethods } from './_factory.js'

/** batch domain facade. */
export function createBatchDomain(adapter) { return domainMethods(adapter, ['getBatch', 'dryRunBatch', 'runBatch', 'cancelBatch']) }
