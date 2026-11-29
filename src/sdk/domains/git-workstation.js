import { domainMethods } from './_factory.js'

export function createGitWorkstationDomain(adapter) {
  return domainMethods(adapter, ['gitGraph', 'gitCommit', 'gitBranches', 'gitStashes', 'gitWorkstationAction'])
}
