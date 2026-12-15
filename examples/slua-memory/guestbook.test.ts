import { describe, it, expect, beforeEach } from 'vitest'
import { loadScript } from '@rezless/vitest'
import type { Script } from '@rezless/vitest'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const SCRIPT = fileURLToPath(new URL('./guestbook.luau', import.meta.url))
const OWNER = '11111111-1111-1111-1111-111111111111'
const touch = (s: Script, key: string, name: string) =>
  s.fire('touch_start', { num_detected: 1, detected: [{ key, name }] })
const visit = (s: Script, count: number) => {
  for (let i = 0; i < count; i++) touch(s, crypto.randomUUID(), `Visitor${i} Resident`)
}

describe('guestbook.luau', () => {
  let s: Script
  beforeEach(async () => {
    s = await loadScript({ source: await readFile(SCRIPT, 'utf8'), filename: SCRIPT, owner: OWNER, memoryLimit: true })
    s.start()
  })

  it('gets the 128 KiB limit of an SLua script', () => {
    expect(s.memoryLimit).toBe(131072)
  })

  it('stays under 10% of its limit after 3000 visitors', () => {
    visit(s, 3000)
    expect(s.usedMemory).toBeLessThan(s.memoryLimit * 0.1)
  })

  it('reports its own memory use to the owner', () => {
    visit(s, 3000)
    touch(s, OWNER, 'Owner')
    const [used, limit] = s.chat.at(-1)!.text.split(' of ').map(Number)
    expect(limit).toBe(s.memoryLimit)
    expect(used).toBeLessThan(limit! * 0.1)
  })
})
