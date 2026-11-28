import { domainMethods } from './_factory.js'

/** machines domain facade. */
export function createMachinesDomain(adapter) {
  return domainMethods(adapter, ['getMachines', 'listMachines', 'toggleMachine', 'reconnectMachine', 'connectAllMachines', 'addMachine', 'removeMachine', 'getSshConfig', 'diagnoseMachine', 'resetMachinePool', 'getHerdrSessions', 'setHerdrSessionIncluded'])
}
