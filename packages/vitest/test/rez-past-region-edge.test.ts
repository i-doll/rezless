import { describe, expect, it } from 'vitest'
import { CHANGED_REGION } from '@rezless/vm'
import { loadLinkset, makeInventoryItem, InventoryType, World } from '../src/index.js'

// https://wiki.secondlife.com/wiki/llRezObject
// https://wiki.secondlife.com/wiki/llRezObjectWithParams
//
// In-world (Aditi, SLua Tideland with SLua Mesa to its west and no region to its east,
// 2026-12-14, two runs each, rezzer in LSL and in SLua): a rezzer at x = 3 or x = 253 rezzed a
// child with llRezObject, llRezAtRoot and llRezObjectWithParams within its 10 m reach.
// - Every child was rezzed in Tideland at the position asked for, past the edge or not: on_rez
//   read SLua Tideland and x = -2, -6, 258 or 262. The rezzer got object_rez for each one,
//   llRezObjectWithParams returned the child's key, and no error was said or shown.
// - Then each child went on as a root placed there does. From x = -2 and -6 it crossed into
//   SLua Mesa (254 and 250) within a second; from 258 and 262, with no region beyond, it went
//   off-world, the owner was told it had gone off-world, and its script said nothing more.
//   At -0.5 and 256.5, within 1 m of the edge, and at 1 and 255 inside, it stayed in Tideland.

const OWNER = '00000000-0000-0000-0000-00000000a001'

const CHILD = `
  list log;
  default {
    on_rez(integer p) { log += ["on_rez", llGetRegionName(), llGetPos()]; }
    changed(integer c) { log += ["changed", c, llGetRegionName(), llGetPos()]; }
  }
`

const CALLS = {
  llRezObject: [(x: number) => `llRezObject("child", <${x}, 48, 30>, ZERO_VECTOR, ZERO_ROTATION, 1);`,
    (x: number) => `ll.RezObject("child", vector(${x}, 48, 30), ZERO_VECTOR, ZERO_ROTATION, 1)`],
  llRezAtRoot: [(x: number) => `llRezAtRoot("child", <${x}, 48, 30>, ZERO_VECTOR, ZERO_ROTATION, 1);`,
    (x: number) => `ll.RezAtRoot("child", vector(${x}, 48, 30), ZERO_VECTOR, ZERO_ROTATION, 1)`],
  llRezObjectWithParams: [(x: number) => `ret = llRezObjectWithParams("child", [REZ_POS, <${x}, 48, 30>, FALSE, FALSE, REZ_PARAM, 1]);`,
    (x: number) => `ret = ll.RezObjectWithParams("child", {REZ_POS, vector(${x}, 48, 30), false, false, REZ_PARAM, 1})`],
} as const

const cases = (xs: number[]) => xs.flatMap(x => Object.entries(CALLS).flatMap(([fn, [lsl, slua]]) => [
  [`LSL ${fn} to x = ${x}`, x, `key ret; list rezzed; default { state_entry() { ${lsl(x)} } object_rez(key id) { rezzed += id; } }`, undefined],
  [`SLua ${fn} to x = ${x}`, x, `ret = NULL_KEY; rezzed = {}\nLLEvents:on("object_rez", function(id) table.insert(rezzed, id) end)\n${slua(x)}`, 'slua' as const],
] as const))

async function rez(source: string, language: 'slua' | undefined, x: number) {
  const world = new World()
  world.addRegion('SLua Tideland', { x: 40960, y: 23296 })
  world.addRegion('SLua Mesa', { x: 40704, y: 23296 })
  const payload = (await loadLinkset({ prims: [{ name: 'child', scripts: [{ name: 'child', source: { source: CHILD } }] }] })).linkset
  const item = makeInventoryItem({ name: 'child', type: InventoryType.OBJECT })
  Object.assign(item, { object: payload })
  const rezzer = await loadLinkset({ world, region: 'SLua Tideland', owner: OWNER, position: { x: x < 128 ? 3 : 253, y: 48, z: 30 },
    prims: [{ name: 'rezzer', inventory: [item], scripts: [{ name: 'rezzer', source: { source }, ...(language ? { language } : {}) }] }] })
  const script = rezzer.scripts['rezzer']!
  script.start()
  rezzer.linkset.advanceTime(1000)
  const child = [...world.linksets, ...world.removedLinksets].find(l => l !== rezzer.linkset)!
  const list = (value: unknown) => Array.isArray(value) ? value : Object.values(value as Record<string, unknown>)
  return { script, child, log: list(child.allScripts()[0]!.global('log')), rezzed: list(script.global('rezzed')) }
}

describe('rezzing at a position past the region edge', () => {
  it.each(cases([-2, -6]))('%s: rezzes in the rezzer\'s region there, then crosses into the region beyond', async (_, x, source, language) => {
    const { script, child, log, rezzed } = await rez(source, language, x)
    expect(log.slice(0, 3)).toEqual(['on_rez', 'SLua Tideland', { x, y: 48, z: 30 }])
    expect(log.slice(3)).toEqual(['changed', CHANGED_REGION, 'SLua Mesa', { x: 256 + x, y: 48, z: 30 }])
    expect(child.region).toBe('SLua Mesa')
    expect(rezzed).toEqual([child.prims[0]!.key])
    if (source.includes('WithParams')) expect(script.global('ret')).toBe(child.prims[0]!.key)
  })

  it.each(cases([258, 262]))('%s: rezzes there, then goes off-world with no region beyond', async (_, x, source, language) => {
    const { script, child, log, rezzed } = await rez(source, language, x)
    expect(log).toEqual(['on_rez', 'SLua Tideland', { x, y: 48, z: 30 }])
    expect(child.dead).toBe(true)
    expect(rezzed).toEqual([child.prims[0]!.key])
    if (source.includes('WithParams')) expect(script.global('ret')).toBe(child.prims[0]!.key)
  })

  it.each(cases([-0.5, 256.5, 1, 255]))('%s: within 1 m of the edge or inside, stays in the region', async (_, x, source, language) => {
    const { child, log } = await rez(source, language, x)
    expect(log).toEqual(['on_rez', 'SLua Tideland', { x, y: 48, z: 30 }])
    expect(child.region).toBe('SLua Tideland')
    expect(child.dead).toBe(false)
  })
})
