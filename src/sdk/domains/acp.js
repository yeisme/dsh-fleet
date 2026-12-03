import { domainMethods } from './_factory.js'

/** acp domain facade. */
export function createAcpDomain(adapter) {
  return domainMethods(adapter, [
    'getAcp',
    'listAcp',
    'connectAcp',
    'disconnectAcp',
    'getAcpPresets',
    'getAcpCatalog',
    'saveAcpProfile',
    'getAcpFrames',
    'respondAcpPermission',
    'setAcpConfig',
    'resumeAcpSession',
    'listHistory',
    'previewHistory',
    'importHistory',
    'getImport',
    'reconnectSession',
    'probePreset',
  ])
}
