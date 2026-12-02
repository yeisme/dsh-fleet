import { domainMethods } from './_factory.js'

/** Agent teams and multi-agent trajectory domain facade. */
export function createTeamsDomain(adapter) {
  return domainMethods(adapter, [
    'getTeams',
    'createTeam',
    'createTeamTask',
    'updateTeamTask',
    'sendTeamMessage',
    'updateTeamMessage',
    'convertTeamMessageToTask',
    'forwardTeamMessage',
    'setTeamState',
    'getTrajectoryWaterfall',
    'exportOtelTrace',
  ])
}
