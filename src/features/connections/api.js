import { createFleetApiClient, HttpAdapter } from '../../sdk/fleet-api-client.js'

export function connectionClient({ transport = null, baseUrl = '' } = {}) {
  if (transport && typeof transport === 'object') return createFleetApiClient({ adapter: transport })
  return createFleetApiClient({ adapter: new HttpAdapter({ baseUrl }) })
}

export function unwrapItems(response, keys = []) {
  if (Array.isArray(response)) return response
  for (const key of keys) if (Array.isArray(response?.[key])) return response[key]
  if (Array.isArray(response?.items)) return response.items
  return []
}

export function unwrapObject(response, keys = []) {
  if (!response || typeof response !== 'object') return {}
  for (const key of keys) if (response[key] && typeof response[key] === 'object') return response[key]
  return response
}
