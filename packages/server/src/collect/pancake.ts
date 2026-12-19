import { RemoteTokenListCollector } from './remote-tokenlist'

export default new RemoteTokenListCollector('pancake', {
  providerKey: 'pancake',
  listKey: 'exchange',
  tokenList: 'https://tokens.pancakeswap.finance/pancakeswap-default.json',
})
