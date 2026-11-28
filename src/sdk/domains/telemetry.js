import { domainMethods } from './_factory.js'

/** telemetry domain facade. */
export function createTelemetryDomain(adapter) {
  return domainMethods(adapter, ['getTelemetry', 'getMetrics', 'getProjectTelemetry', 'getHostTelemetry'])
}
