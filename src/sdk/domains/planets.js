import { domainMethods } from './_factory.js'

/** planets domain facade. */
export function createPlanetsDomain(adapter) {
  return domainMethods(adapter, ['getPlanets', 'getPlanet', 'getState'])
}
