import { domainMethods } from './_factory.js'
import { derivePlanets } from '../../../shared/contracts/planet-kernel.js'

/** planets domain facade. */
export function createPlanetsDomain(adapter) {
  return {
    async getPlanets(...args) {
      if (typeof adapter?.getPlanets === 'function') return adapter.getPlanets(...args)
      const state = typeof adapter?.getState === 'function' ? await adapter.getState(...args) : null
      return state?.projects ? state : derivePlanets(state || {})
    },
    async getPlanet(id, ...args) { const state = await this.getPlanets(...args); return state?.projects?.find((project) => String(project.id) === String(id)) || null },
    async getState(...args) { return this.getPlanets(...args) },
  }
}
