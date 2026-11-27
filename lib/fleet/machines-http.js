/**
 * HTTP routes for Remote Herdr Federation (`/plugin/fleet/machines*`):
 *  - GET  /plugin/fleet/machines
 *  - POST /plugin/fleet/machines/toggle
 *  - POST /plugin/fleet/machines/reconnect
 *  - POST /plugin/fleet/machines/connect-all
 *  - POST /plugin/fleet/machines/add
 *  - POST /plugin/fleet/machines/remove
 *  - GET  /plugin/fleet/machines/ssh-config
 *  - POST /plugin/fleet/machines/diagnose
 *
 * Follows the exact transport security guards (`lib/security.js`) and contract error shape
 * (`{ ok: false, reason, message, detail? }`) of `lib/fleet/v2-http.js` and `lib/fleet/bots-http.js`.
 */
import { HttpError, guardRequest, readJsonBody, requireJson } from '../security.js'
import {
  assertValidMachineLabel,
  assertValidSessionName,
  assertValidSshTarget,
  diagnoseMachine as defaultDiagnoseMachine,
  listSshConfigHosts as defaultListSshConfigHosts,
} from '../herdr/machines.js'

export const MACHINES_PATHS = Object.freeze({
  list: '/plugin/fleet/machines',
  toggle: '/plugin/fleet/machines/toggle',
  reconnect: '/plugin/fleet/machines/reconnect',
  connectAll: '/plugin/fleet/machines/connect-all',
  add: '/plugin/fleet/machines/add',
  remove: '/plugin/fleet/machines/remove',
  sshConfig: '/plugin/fleet/machines/ssh-config',
  diagnose: '/plugin/fleet/machines/diagnose',
})

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isTyped = (error) => typeof error?.reason === 'string' && Number.isInteger(error?.status)
const bad = (message) => new HttpError(400, 'invalid-request', message)

function defaultJson(response, status, payload, headers = {}) {
  const text = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
    ...headers,
  })
  response.end(text)
}

function errorBody(error) {
  const body = { ok: false, reason: error.reason, message: error.message }
  if (error.detail !== undefined) body.detail = error.detail
  return body
}

/** `code @ file:line:col` of the first stack frame; never the error message. */
function where(error) {
  const frame = String(error?.stack ?? '').split('\n').find((line) => line.trimStart().startsWith('at '))
  return `${error?.code ?? '-'} @ ${frame ? frame.trim().replace(/^at /, '') : 'unknown'}`
}

async function readOptionalJsonBody(request) {
  try {
    return await readJsonBody(request)
  } catch (error) {
    if (error instanceof HttpError && error.status === 400 && error.message === 'request body is empty') {
      return {}
    }
    throw error
  }
}

async function runAuth({ connection, authCheck }, request) {
  if (typeof authCheck === 'function') {
    const verdict = await authCheck(request)
    if (verdict === false) {
      throw new HttpError(403, 'forbidden', 'request not allowed')
    }
    if (verdict !== undefined && verdict !== null && verdict !== true) {
      throw new HttpError(403, 'forbidden', 'request not allowed')
    }
    return
  }
  if (connection && typeof connection.requestRejection === 'function') {
    guardRequest(connection, request)
    return
  }
  throw new HttpError(403, 'forbidden', 'request not allowed')
}

/**
 * Create HTTP endpoints for `/plugin/fleet/machines*`.
 * Supports both `v2-http.js` style (`{ manager, connection, logger }`) and explicit `{ manager, authCheck, json }`.
 *
 * @param {{
 *   manager: {
 *     listMachines(): object[] | Promise<object[]>,
 *     discover?(opts?: object): Promise<object[]>,
 *     toggle(label: string, opts: object): Promise<object>,
 *     reconnect(label: string): Promise<object>,
 *     connectAllReachable(): Promise<object>,
 *     addMachine(input: object): Promise<object>,
 *     removeMachine(label: string): Promise<object>,
 *   },
 *   connection?: { requestRejection(request: object): unknown },
 *   authCheck?: (request: object) => unknown,
 *   json?: (response: object, status: number, payload: object, headers?: object) => void,
 *   logger?: { warn?: (...args: unknown[]) => void },
 * }} deps
 */
export function createMachineEndpoints({
  manager,
  connection = null,
  authCheck = null,
  json = defaultJson,
  logger = null,
  sshConfigPath = null,
  diagnoseRunner = null,
} = {}) {
  const sendJson = typeof json === 'function' ? json : defaultJson

  const routes = {
    [MACHINES_PATHS.list]: {
      GET: async (request, response) => {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const refresh = url.searchParams.get('refresh')
        if ((refresh === '1' || refresh === 'true') && typeof manager.discover === 'function') {
          await manager.discover({ checkStatus: true })
        }
        const machines = await manager.listMachines()
        sendJson(response, 200, { ok: true, machines })
      },
    },

    [MACHINES_PATHS.toggle]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        if (!isPlainObject(body)) throw bad('request body must be a JSON object')
        const label = assertValidMachineLabel(body.label, { rejectReserved: true })
        if (body.fleetEnabled === undefined && body.readOnly === undefined) {
          throw bad('fleetEnabled or readOnly is required')
        }
        if (body.fleetEnabled !== undefined && typeof body.fleetEnabled !== 'boolean') {
          throw bad('fleetEnabled must be a boolean')
        }
        if (body.readOnly !== undefined && typeof body.readOnly !== 'boolean') {
          throw bad('readOnly must be a boolean')
        }
        const machine = await manager.toggle(label, {
          fleetEnabled: body.fleetEnabled,
          readOnly: body.readOnly,
        })
        const machines = await manager.listMachines()
        sendJson(response, 200, { ok: true, machine, machines })
      },
    },

    [MACHINES_PATHS.reconnect]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        if (!isPlainObject(body)) throw bad('request body must be a JSON object')
        const label = assertValidMachineLabel(body.label, { rejectReserved: true })
        const machine = await manager.reconnect(label)
        const machines = await manager.listMachines()
        sendJson(response, 200, { ok: true, machine, machines })
      },
    },

    [MACHINES_PATHS.connectAll]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readOptionalJsonBody(request)
        if (!isPlainObject(body)) throw bad('request body must be a JSON object')
        const result = await manager.connectAllReachable()
        const machines = Array.isArray(result?.machines) ? result.machines : await manager.listMachines()
        sendJson(response, 200, {
          ok: true,
          connected: Array.isArray(result?.connected) ? result.connected : [],
          failed: Array.isArray(result?.failed) ? result.failed : [],
          machines,
        })
      },
    },

    [MACHINES_PATHS.add]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        if (!isPlainObject(body)) throw bad('request body must be a JSON object')
        const label = assertValidMachineLabel(body.label, { rejectReserved: true })
        const target = assertValidSshTarget(body.target)
        const session = assertValidSessionName(body.session)
        if (body.readOnly !== undefined && typeof body.readOnly !== 'boolean') {
          throw bad('readOnly must be a boolean')
        }
        if (body.fleetEnabled !== undefined && typeof body.fleetEnabled !== 'boolean') {
          throw bad('fleetEnabled must be a boolean')
        }
        const machine = await manager.addMachine({
          label,
          target,
          session,
          readOnly: body.readOnly === true,
          fleetEnabled: body.fleetEnabled === true,
        })
        const machines = await manager.listMachines()
        sendJson(response, 200, { ok: true, machine, machines })
      },
    },

    [MACHINES_PATHS.remove]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        if (!isPlainObject(body)) throw bad('request body must be a JSON object')
        const label = assertValidMachineLabel(body.label, { rejectReserved: true })
        const result = await manager.removeMachine(label)
        const machines = await manager.listMachines()
        sendJson(response, 200, { ok: true, label, removed: result?.removed ?? true, machines })
      },
    },

    [MACHINES_PATHS.sshConfig]: {
      GET: async (_request, response) => {
        let hosts
        if (typeof manager?.listSshConfigHosts === 'function') {
          hosts = await manager.listSshConfigHosts({ sshConfigPath })
        } else if (typeof manager?.machineRegistry?.listSshConfigHosts === 'function') {
          hosts = manager.machineRegistry.listSshConfigHosts({ sshConfigPath })
        } else {
          const machines = typeof manager?.listMachines === 'function' ? await manager.listMachines() : []
          const managedLabels = new Set(Array.isArray(machines) ? machines.map((m) => m?.label).filter(Boolean) : [])
          hosts = defaultListSshConfigHosts({ sshConfigPath, managedLabels })
        }
        sendJson(response, 200, { ok: true, hosts: Array.isArray(hosts) ? hosts : [] })
      },
    },

    [MACHINES_PATHS.diagnose]: {
      POST: async (request, response) => {
        requireJson(request)
        const body = await readJsonBody(request)
        if (!isPlainObject(body)) throw bad('request body must be a JSON object')
        const label = assertValidMachineLabel(body.label, { rejectReserved: true })
        let timeoutMs
        if (body.timeoutMs !== undefined) {
          if (typeof body.timeoutMs !== 'number' || !Number.isFinite(body.timeoutMs) || body.timeoutMs < 500 || body.timeoutMs > 30_000) {
            throw bad('timeoutMs must be a number between 500 and 30000')
          }
          timeoutMs = Math.floor(body.timeoutMs)
        }
        const diagOpts = {}
        if (timeoutMs !== undefined) diagOpts.timeoutMs = timeoutMs
        if (typeof diagnoseRunner === 'function') diagOpts.runner = diagnoseRunner

        let diagnosis
        if (typeof manager?.diagnoseMachine === 'function') {
          diagnosis = await manager.diagnoseMachine(label, diagOpts)
        } else if (typeof manager?.machineRegistry?.diagnoseMachine === 'function') {
          diagnosis = await manager.machineRegistry.diagnoseMachine(label, diagOpts)
        } else {
          const machines = typeof manager?.listMachines === 'function' ? await manager.listMachines() : []
          const found = Array.isArray(machines) ? machines.find((m) => m?.label === label) : null
          if (!found) throw new HttpError(404, 'unknown-machine', `Unknown machine "${label}".`)
          diagnosis = await defaultDiagnoseMachine(label, {
            ...diagOpts,
            target: found.target,
            session: found.session,
          })
        }
        sendJson(response, 200, diagnosis)
      },
    },
  }

  const endpoints = Object.entries(routes).map(([routePath, handlers]) => ({
    path: routePath,
    async handler(request, response) {
      try {
        await runAuth({ connection, authCheck }, request)
        const handle = handlers[String(request.method ?? 'GET').toUpperCase()]
        if (handle === undefined) {
          throw Object.assign(
            new HttpError(405, 'method-not-allowed', 'method not allowed'),
            { allow: Object.keys(handlers).join(', ') },
          )
        }
        await handle(request, response)
      } catch (error) {
        if (response.headersSent) {
          try { response.end() } catch { /* already closed */ }
          return
        }
        const headers = error?.allow ? { allow: error.allow } : {}
        if (error?.status === 413) headers.connection = 'close'
        if (isTyped(error)) {
          sendJson(response, error.status, errorBody(error), headers)
          return
        }
        logger?.warn?.('fleet-machines: %s failed: %s %s', routePath, String(error?.name ?? 'Error'), where(error))
        sendJson(response, 500, { ok: false, reason: 'internal', message: 'internal error' })
      }
    },
  }))

  return { endpoints }
}

/**
 * Register the `/plugin/fleet/machines*` routes on the DSH web server with `ctx.effect` lifecycle cleanup.
 * @param ctx host root context (`ctx.webServer`, `ctx.connection`, `ctx.effect`, `ctx.logger`)
 */
export function installMachineRoutes(ctx, { manager, sshConfigPath = null, diagnoseRunner = null } = {}) {
  const machines = createMachineEndpoints({
    manager,
    connection: ctx.connection,
    logger: ctx.logger,
    sshConfigPath,
    diagnoseRunner,
  })
  for (const { path: routePath, handler } of machines.endpoints) {
    ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: routePath, handler }), `fleet-machines: ${routePath}`)
  }
  return machines
}
