import { frame } from '../sse.js'
import { createDelta, createPlanetsDelta } from './delta.js'

const DEFAULT_MAX_BUFFER_SIZE = 64

function parsePositiveInt(value) {
  if (value === undefined || value === null) return null
  const text = String(value).trim()
  if (!/^\d+$/.test(text)) return null
  const num = Number(text)
  return Number.isSafeInteger(num) && num > 0 ? num : null
}

function extractLastEventId(response, opts = {}) {
  const fromOpt = parsePositiveInt(opts.lastEventId)
  if (fromOpt !== null) return fromOpt

  const req = opts.request ?? response?.req ?? null
  if (!req) return null

  const headers = req.headers
  if (headers) {
    const headerVal = typeof headers.get === 'function'
      ? (headers.get('last-event-id') ?? headers.get('Last-Event-ID'))
      : (headers['last-event-id'] ?? headers['Last-Event-ID'])
    const fromHeader = parsePositiveInt(headerVal)
    if (fromHeader !== null) return fromHeader
  }

  if (typeof req.url === 'string' && req.url.includes('lastEventId')) {
    try {
      const url = new URL(req.url, 'http://localhost')
      const fromQuery = parsePositiveInt(url.searchParams.get('lastEventId'))
      if (fromQuery !== null) return fromQuery
    } catch { /* ignore malformed url */ }
  }

  return null
}

export function createStreamHub({
  heartbeatMs = 15000,
  throttleMs = 150,
  maxBufferSize = DEFAULT_MAX_BUFFER_SIZE,
  now = Date.now,
  logger,
} = {}) {
  const bufferLimit = Number.isInteger(maxBufferSize) && maxBufferSize >= 1 ? maxBufferSize : DEFAULT_MAX_BUFFER_SIZE
  const clients = new Set()
  const deltaBuffer = []
  let nextEventId = 0
  let lastEvictedDeltaId = 0
  let totalConnections = 0
  let deltaReplays = 0
  let fullResyncs = 0
  let timer = null
  let pending = null
  let pendingPlanets = null
  let throttle = null

  const pushBufferedDelta = (event, payload, encoded, revision) => {
    const id = nextEventId
    deltaBuffer.push({ id, event, payload, encoded, revision })
    while (deltaBuffer.length > bufferLimit) {
      const evicted = deltaBuffer.shift()
      if (evicted && evicted.id > lastEvictedDeltaId) {
        lastEvictedDeltaId = evicted.id
      }
    }
  }

  const stopTimer = () => {
    if (!clients.size && timer) {
      clearInterval(timer)
      timer = null
    }
  }

  const startTimer = () => {
    if (timer) return
    timer = setInterval(() => {
      for (const client of [...clients]) {
        if (client.blockedSince === null) client.write(': ping\n\n')
        else if (now() - client.blockedSince > 30000) client.drop()
      }
    }, heartbeatMs)
    timer.unref?.()
  }

  const flush = () => {
    throttle = null
    if (pending) {
      const { state, previous } = pending
      pending = null
      const payload = createDelta(previous, state)
      const id = ++nextEventId
      const encoded = frame({ event: 'delta', id, data: payload })
      pushBufferedDelta('delta', payload, encoded, state?.revision ?? null)
      for (const client of [...clients]) if (client.delta) client.sendFrame(encoded, { state })
    }
    if (pendingPlanets) {
      const { planets, previous } = pendingPlanets
      pendingPlanets = null
      const payload = createPlanetsDelta(previous, planets)
      const id = ++nextEventId
      const encoded = frame({ event: 'planets-delta', id, data: payload })
      pushBufferedDelta('planets-delta', payload, encoded, planets?.revision ?? null)
      for (const client of [...clients]) if (client.planets) client.sendFrame(encoded, { planets })
    }
  }

  const schedule = () => {
    if (!throttle) {
      throttle = setTimeout(flush, throttleMs)
      throttle.unref?.()
    }
  }

  const add = (response, opts = {}) => {
    const { state, planets, delta = false, subscribePlanets = false } = opts
    const requestedLastId = extractLastEventId(response, opts)
    totalConnections += 1

    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    const client = {
      delta,
      planets: subscribePlanets,
      latestState: state,
      latestPlanets: planets,
      sentStateRev: null,
      sentPlanetsRev: null,
      blockedSince: null,
      needsFull: false,
      needsPlanetsFull: false,
      closed: false,
      drop() {
        if (client.closed) return
        client.closed = true
        clients.delete(client)
        stopTimer()
        try { response.end() } catch { /* closed */ }
      },
      write(chunk) {
        if (client.closed) return
        try {
          if (!response.write(chunk) && client.blockedSince === null) {
            client.blockedSince = now()
            response.once?.('drain', () => {
              client.blockedSince = null
              if (client.closed) return
              if (client.needsFull) {
                client.needsFull = false
                if (client.latestState && client.latestState.revision !== client.sentStateRev) {
                  client.sentStateRev = client.latestState.revision
                  fullResyncs += 1
                  const id = ++nextEventId
                  client.write(frame({ event: 'state', id, data: client.latestState }))
                }
              }
              if (client.planets && client.needsPlanetsFull && client.blockedSince === null) {
                client.needsPlanetsFull = false
                if (client.latestPlanets && client.latestPlanets.revision !== client.sentPlanetsRev) {
                  client.sentPlanetsRev = client.latestPlanets.revision
                  const id = ++nextEventId
                  client.write(frame({ event: 'planets', id, data: client.latestPlanets }))
                }
              }
            })
          }
        } catch (error) {
          logger?.(error)
          client.drop()
        }
      },
      sendFrame(encoded, latest = {}) {
        if (client.closed) return
        if (latest.state) client.latestState = latest.state
        if (latest.planets) client.latestPlanets = latest.planets
        if (client.blockedSince !== null) {
          if (latest.state) client.needsFull = true
          if (latest.planets) client.needsPlanetsFull = true
          return
        }
        if (latest.state) client.sentStateRev = latest.state.revision
        if (latest.planets) client.sentPlanetsRev = latest.planets.revision
        client.write(encoded)
      },
    }
    clients.add(client)
    response.once?.('close', client.drop)
    response.once?.('error', client.drop)
    startTimer()

    const canReplay = delta === true
      && requestedLastId !== null
      && requestedLastId >= lastEvictedDeltaId
      && requestedLastId <= nextEventId

    if (canReplay) {
      deltaReplays += 1
      const missed = deltaBuffer.filter((entry) => (
        entry.id > requestedLastId
        && (entry.event === 'delta' || (subscribePlanets && entry.event === 'planets-delta'))
      ))
      client.sentStateRev = state?.revision ?? null
      if (subscribePlanets && planets) client.sentPlanetsRev = planets.revision ?? null
      for (const entry of missed) {
        if (client.closed) break
        if (client.blockedSince !== null) {
          client.needsFull = true
          if (subscribePlanets) client.needsPlanetsFull = true
          break
        }
        client.write(entry.encoded)
      }
      return client
    }

    if (requestedLastId !== null) {
      fullResyncs += 1
    }

    client.sentStateRev = state?.revision ?? null
    const stateEventId = ++nextEventId
    client.write(frame({ event: 'state', id: stateEventId, data: state }))
    if (subscribePlanets && planets) {
      if (client.blockedSince !== null) {
        client.needsPlanetsFull = true
      } else {
        client.sentPlanetsRev = planets.revision ?? null
        const planetsEventId = ++nextEventId
        client.write(frame({ event: 'planets', id: planetsEventId, data: planets }))
      }
    }
    return client
  }

  const getStats = () => ({
    activeClients: clients.size,
    totalConnections,
    deltaReplays,
    fullResyncs,
    bufferedDeltas: deltaBuffer.length,
    maxBufferSize: bufferLimit,
    lastEventId: nextEventId,
  })

  return {
    get size() { return clients.size },
    add,
    getStats,
    stats: getStats,
    broadcast({ state, previous, planets, previousPlanets }) {
      if (pending) pending.state = state
      else pending = { state, previous }
      if (planets) {
        if (pendingPlanets) pendingPlanets.planets = planets
        else pendingPlanets = { planets, previous: previousPlanets }
      }
      for (const client of clients) {
        client.latestState = state
        if (planets) client.latestPlanets = planets
      }
      schedule()
    },
    close() {
      if (throttle) {
        clearTimeout(throttle)
        throttle = null
      }
      for (const client of [...clients]) client.drop()
      stopTimer()
    },
  }
}
