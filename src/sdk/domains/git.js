import { domainMethods } from './_factory.js'

/** git domain facade. */
export function createGitDomain(adapter) {
  return domainMethods(adapter, ['getGitDiff', 'getGitBlame', 'getGitContext', 'getGitHistory', 'gitAction', 'getGitStash', 'gitPreflight', 'getGitStatus', 'getGitCapabilities'])
}
