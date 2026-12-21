import { describe, expect, it } from 'vitest'

// Phase 2's crypto tests depend on WebCrypto being available in Node.
describe('test environment', () => {
  it('provides WebCrypto and Compression Streams', () => {
    expect(globalThis.crypto?.subtle).toBeDefined()
    expect(typeof CompressionStream).toBe('function')
  })
})
