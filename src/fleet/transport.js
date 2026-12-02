/** Backwards-compatible transport names backed by the headless SDK adapters. */
import { HttpAdapter, resolveFleetBase } from '../sdk/adapters/http.js'
import { FixtureAdapter, SCENARIO_NAMES, TIME_FIELDS, rebaseTimestamps, validateActShape } from '../sdk/adapters/fixture.js'
import { createTeamsDomain } from '../sdk/domains/teams.js'
import { createTimeTravelDomain } from '../sdk/domains/timetravel.js'
export { HttpAdapter as LiveTransport, FixtureAdapter, SCENARIO_NAMES, TIME_FIELDS, rebaseTimestamps, validateActShape }
export { FixtureAdapter as FixtureTransport }
export { createTeamsDomain, createTimeTravelDomain }
export { WHITELIST_KEYS, VERBS, SPAWN_KINDS, AGENT_NAME_RE } from '../../shared/contracts/constants.js'
export { resolveFleetBase }

export const TEAM_TRANSPORT_METHODS = Object.freeze([
  'getTeams',
  'createTeam',
  'createTeamTask',
  'updateTeamTask',
  'sendTeamMessage',
  'setTeamState',
  'getTrajectoryWaterfall',
  'exportOtelTrace',
])

export const TIMETRAVEL_TRANSPORT_METHODS = Object.freeze([
  'listCheckpoints',
  'createCheckpoint',
  'diffCheckpoint',
  'restoreCheckpoint',
  'forkSessionAtStep',
  'compareTrajectories',
])

export const ACP_V2_TRANSPORT_METHODS = Object.freeze([
  'setAcpSessionConfig',
  'respondAcpElicitation',
  'authenticateAcpSession',
])

export function createTransport(options = {}) {
  return options.kind === 'fixture' || options.scenario ? new FixtureAdapter(options) : new HttpAdapter(options)
}
