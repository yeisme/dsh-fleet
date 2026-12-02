import { domainMethods } from './_factory.js'

/** bots domain facade. */
export function createBotsDomain(adapter) {
  return domainMethods(adapter, [
    'listBots',
    'registerBot',
    'updateBot',
    'rotateBotToken',
    'disableBot',
    'enableBot',
    'getBotFrames',
    'sendBotMessage',
    'triggerBotCardAction',
  ])
}
