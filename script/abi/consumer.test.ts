// The integration test places this consumer next to the generated ERC-20 module.
import { diamondAbi } from './erc20'

type Method = Extract<typeof diamondAbi[number], { type: 'function' }>
type Argument<P> = P extends { type: 'address' } ? `0x${string}`
  : P extends { type: 'uint256' } ? bigint : never
type ArgumentsOf<T extends readonly unknown[]> = { [K in keyof T]: Argument<T[K]> }
type Call = { [M in Method as M['name']]: [M['name'], ...ArgumentsOf<M['inputs']>] }[Method['name']]

declare function encodeCall(...call: Call): string
declare const wallet: `0x${string}`

encodeCall('balanceOf', wallet)
encodeCall('transfer', wallet, 17n)
// @ts-expect-error The base token has no pause route.
encodeCall('pause')
// @ts-expect-error An address cannot be passed as the transfer amount.
encodeCall('transfer', wallet, wallet)
