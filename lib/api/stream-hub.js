import { frame } from '../sse.js'
import { createDelta, createPlanetsDelta } from './delta.js'

export function createStreamHub({ heartbeatMs = 15000, throttleMs = 150, now = Date.now, logger } = {}) {
  const clients = new Set()
  let timer = null
  let pending = null
  let pendingPlanets = null
  let throttle = null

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
      const encoded = frame({ event: 'delta', id: state.revision, data: createDelta(previous, state) })
      for (const client of [...clients]) if (client.delta) client.sendFrame(encoded, { state })
    }
    if (pendingPlanets) {
      const { planets, previous } = pendingPlanets
      pendingPlanets = null
      const encoded = frame({ event: 'planets-delta', id: planets.revision, data: createPlanetsDelta(previous, planets) })
      for (const client of [...clients]) if (client.planets) client.sendFrame(encoded, { planets })
    }
  }

  const schedule = () => {
    if (!throttle) {
      throttle = setTimeout(flush, throttleMs)
      throttle.unref?.()
    }
  }

  const add = (response, { state, planets, delta = false, subscribePlanets = false } = {}) => {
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
      blockedSince: null,
      needsFull: false,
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
          if (!response.write(chunk)) {
            client.needsFull = true
            if (client.blockedSince === null) {
              client.blockedSince = now()
              response.once?.('drain', () => {
                client.blockedSince = null
                if (client.closed || !client.needsFull) return
                client.needsFull = false
                client.write(frame({ event: 'state', id: client.latestState?.revision, data: client.latestState }))
                if (client.planets && client.latestPlanets && client.blockedSince === null) {
                  client.write(frame({ event: 'planets', id: client.latestPlanets.revision, data: client.latestPlanets }))
                }
              })
            }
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
          client.needsFull = true
          return
        }
        client.write(encoded)
      },
    }
    clients.add(client)
    response.once?.('close', client.drop)
    response.once?.('error', client.drop)
    startTimer()
    client.write(frame({ event: 'state', id: state?.revision, data: state }))
    if (subscribePlanets && planets && client.blockedSince === null) {
      client.write(frame({ event: 'planets', id: planets.revision, data: planets }))
    }
    return client
  }

  return {
    get size() { return clients.size },
    add,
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
