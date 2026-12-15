import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadLinkset, loadScript, World, makeInventoryItem, InventoryType, type SwallowedRules } from '../src/index.js'

// A rule that is missing a value takes the next rule's constant as that value, and
// Second Life runs the list that way without a word: https://wiki.secondlife.com/wiki/llRezObjectWithParams
// rezless reads the list the same way, and warns where a value slot holds one of the
// function's own rule constants as the script wrote it.

const warnings = () => vi.mocked(console.warn).mock.calls.map((c) => String(c[0]))

afterEach(() => vi.restoreAllMocks())

function quiet() {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
}

async function run(body: string, swallowedRules?: SwallowedRules, globals = '') {
  const s = await loadScript({
    source: `${globals}\ndefault { state_entry() {\n${body}\n} }`,
    filename: 'rules.lsl',
    ...(swallowedRules ? { swallowedRules } : {}),
  })
  s.start()
  return s
}

const MISSING_VEL = `llRezObjectWithParams("payload", [
  REZ_POS, llGetPos(), FALSE, TRUE,
  REZ_VEL, <10, 0, 0>,
  REZ_FLAGS, REZ_FLAG_TEMP | REZ_FLAG_PHYSICAL
]);`
const VEL_MESSAGE = 'rules.lsl:6: llRezObjectWithParams reads REZ_FLAGS as a value of REZ_VEL, not as a rule; REZ_VEL may be missing a value'

describe('rule constants read as values', () => {
  it('warns once per call, naming the function, the rule, the constant and its line', async () => {
    quiet()
    const s = await run(`integer i; for (i = 0; i < 3; ++i) ${MISSING_VEL}`)
    expect(s.hasStarted).toBe(true)
    expect(warnings()).toEqual([VEL_MESSAGE])
  })

  it.each([
    ['the rule given all its values', 'REZ_VEL, <10, 0, 0>, FALSE, FALSE, REZ_FLAGS, 3'],
    ['a literal in the slot', 'REZ_VEL, <10, 0, 0>, 1, 3'],
    ['TRUE in the slot', 'REZ_VEL, <10, 0, 0>, TRUE, 3'],
    ['a variable in the slot', 'REZ_VEL, <10, 0, 0>, v, 3'],
    ['a constant of another family in the slot', 'REZ_VEL, <10, 0, 0>, PRIM_TYPE_BOX, LINK_THIS'],
    ['a rule constant cast to integer', 'REZ_VEL, <10, 0, 0>, (integer)REZ_FLAGS, 3'],
  ])('says nothing for %s', async (_, rules) => {
    quiet()
    await run(`integer v = 1; llRezObjectWithParams("payload", [${rules}]);`)
    expect(warnings()).toEqual([])
  })

  it('follows a list held in a variable, joined with +, and returned from a function', async () => {
    quiet()
    await run(
      `list a = [REZ_VEL, <10, 0, 0>];
list b = [REZ_FLAGS, 3];
llRezObjectWithParams("payload", a + b);
llRezObjectWithParams("payload", made());
llRezObjectWithParams("payload", g + [REZ_FLAGS, 3]);
llRezObjectWithParams("payload", [REZ_VEL, <1, 0, 0>] + REZ_FLAGS + 3);
llRezObjectWithParams("payload", llList2List(a + b, 0, -1));
llRezObjectWithParams("payload", llList2ListStrided(a + b, 0, -1, 1));
llRezObjectWithParams("payload", llListSort(a + b, 4, TRUE));`,
      undefined,
      `list g = [REZ_VEL, <10, 0, 0>];
list made() { list l = [REZ_VEL, ZERO_VECTOR]; l += [REZ_FLAGS]; return l + [2]; }`,
    )
    expect(warnings()).toEqual([
      'rules.lsl:5: llRezObjectWithParams reads REZ_FLAGS as a value of REZ_VEL, not as a rule; REZ_VEL may be missing a value',
      'rules.lsl:2: llRezObjectWithParams reads REZ_FLAGS as a value of REZ_VEL, not as a rule; REZ_VEL may be missing a value',
      'rules.lsl:8: llRezObjectWithParams reads REZ_FLAGS as a value of REZ_VEL, not as a rule; REZ_VEL may be missing a value',
      'rules.lsl:9: llRezObjectWithParams reads REZ_FLAGS as a value of REZ_VEL, not as a rule; REZ_VEL may be missing a value',
      'rules.lsl:5: llRezObjectWithParams reads REZ_FLAGS as a value of REZ_VEL, not as a rule; REZ_VEL may be missing a value',
      'rules.lsl:5: llRezObjectWithParams reads REZ_FLAGS as a value of REZ_VEL, not as a rule; REZ_VEL may be missing a value',
      'rules.lsl:5: llRezObjectWithParams reads REZ_FLAGS as a value of REZ_VEL, not as a rule; REZ_VEL may be missing a value',
    ])
  })

  it.each([
    ['llSetPrimitiveParams([PRIM_COLOR, ALL_SIDES, <1, 0, 0>, PRIM_GLOW, ALL_SIDES, 0.5]);', 'llSetPrimitiveParams', 'PRIM_GLOW', 'PRIM_COLOR'],
    ['llSetLinkPrimitiveParamsFast(LINK_THIS, [PRIM_SIZE, PRIM_TEXT, "hi", <1, 1, 1>, 1.0]);', 'llSetLinkPrimitiveParamsFast', 'PRIM_TEXT', 'PRIM_SIZE'],
    ['llSetLinkPrimitiveParams(LINK_THIS, [PRIM_LINK_TARGET, PRIM_SIZE, <1, 1, 1>]);', 'llSetLinkPrimitiveParams', 'PRIM_SIZE', 'PRIM_LINK_TARGET'],
    ['list l = llGetPrimitiveParams([PRIM_COLOR, PRIM_SIZE]);', 'llGetPrimitiveParams', 'PRIM_SIZE', 'PRIM_COLOR'],
    ['list l = llGetLinkPrimitiveParams(LINK_THIS, [PRIM_TEXTURE, PRIM_NAME]);', 'llGetLinkPrimitiveParams', 'PRIM_NAME', 'PRIM_TEXTURE'],
    ['llParticleSystem([PSYS_PART_FLAGS, PSYS_SRC_PATTERN, PSYS_SRC_PATTERN_EXPLODE]);', 'llParticleSystem', 'PSYS_SRC_PATTERN', 'PSYS_PART_FLAGS'],
    ['llParticleSystem([PSYS_PART_START_COLOR, PSYS_PART_START_ALPHA, 1.0]);', 'llParticleSystem', 'PSYS_PART_START_ALPHA', 'PSYS_PART_START_COLOR'],
    ['llLinkParticleSystem(LINK_THIS, [PSYS_SRC_MAX_AGE, PSYS_PART_MAX_AGE, 2.0]);', 'llLinkParticleSystem', 'PSYS_PART_MAX_AGE', 'PSYS_SRC_MAX_AGE'],
    ['llSetCameraParams([CAMERA_ACTIVE, CAMERA_DISTANCE, 3.0]);', 'llSetCameraParams', 'CAMERA_DISTANCE', 'CAMERA_ACTIVE'],
    ['llHTTPRequest("https://example.com", [HTTP_CUSTOM_HEADER, "X-A", HTTP_METHOD, "POST"], "");', 'llHTTPRequest', 'HTTP_METHOD', 'HTTP_CUSTOM_HEADER'],
    ['list l = llCastRay(ZERO_VECTOR, <0, 0, 1>, [RC_MAX_HITS, RC_REJECT_TYPES, RC_REJECT_AGENTS]);', 'llCastRay', 'RC_REJECT_TYPES', 'RC_MAX_HITS'],
    ['llSetPrimMediaParams(0, [PRIM_MEDIA_AUTO_PLAY, PRIM_MEDIA_CURRENT_URL, "https://example.com"]);', 'llSetPrimMediaParams', 'PRIM_MEDIA_CURRENT_URL', 'PRIM_MEDIA_AUTO_PLAY'],
    ['llSetLinkMedia(LINK_THIS, 0, [PRIM_MEDIA_AUTO_PLAY, PRIM_MEDIA_CURRENT_URL, "https://example.com"]);', 'llSetLinkMedia', 'PRIM_MEDIA_CURRENT_URL', 'PRIM_MEDIA_AUTO_PLAY'],
    ['llCreateCharacter([CHARACTER_DESIRED_SPEED, CHARACTER_MAX_SPEED, 5.0]);', 'llCreateCharacter', 'CHARACTER_MAX_SPEED', 'CHARACTER_DESIRED_SPEED'],
    ['llUpdateCharacter([CHARACTER_DESIRED_SPEED, CHARACTER_MAX_SPEED, 5.0]);', 'llUpdateCharacter', 'CHARACTER_MAX_SPEED', 'CHARACTER_DESIRED_SPEED'],
    ['llSetKeyframedMotion([], [KFM_MODE, KFM_DATA, KFM_ROTATION]);', 'llSetKeyframedMotion', 'KFM_DATA', 'KFM_MODE'],
    ['list l = llGetAttachedListFiltered(llGetOwner(), [FILTER_INCLUDE, FILTER_FLAGS, 1]);', 'llGetAttachedListFiltered', 'FILTER_FLAGS', 'FILTER_INCLUDE'],
    ['llGiveAgentInventory(llGetOwner(), "f", [], [TRANSFER_DEST, TRANSFER_FLAGS, 0]);', 'llGiveAgentInventory', 'TRANSFER_FLAGS', 'TRANSFER_DEST'],
    ['llSetParcelForSale(TRUE, [PARCEL_SALE_PRICE, PARCEL_SALE_AGENT, NULL_KEY]);', 'llSetParcelForSale', 'PARCEL_SALE_AGENT', 'PARCEL_SALE_PRICE'],
    ['llSetLinkGLTFOverrides(LINK_THIS, 0, [OVERRIDE_GLTF_BASE_ALPHA, OVERRIDE_GLTF_METALLIC_FACTOR, 0.5]);', 'llSetLinkGLTFOverrides', 'OVERRIDE_GLTF_METALLIC_FACTOR', 'OVERRIDE_GLTF_BASE_ALPHA'],
    ['llSetGroundTexture([TERRAIN_HEIGHT_RANGE_NE, TERRAIN_HEIGHT_RANGE_NW, 1.0, 2.0]);', 'llSetGroundTexture', 'TERRAIN_HEIGHT_RANGE_NW', 'TERRAIN_HEIGHT_RANGE_NE'],
    ['llSetEnvironment(ZERO_VECTOR, [SKY_GAMMA, SKY_GLOW, <1, 1, 1>, 1.0]);', 'llSetEnvironment', 'SKY_GLOW', 'SKY_GAMMA'],
    ['llSetAgentEnvironment(llGetOwner(), 0.0, [WATER_FOG, WATER_BLUR_MULTIPLIER, 1.0]);', 'llSetAgentEnvironment', 'WATER_BLUR_MULTIPLIER', 'WATER_FOG'],
    ['llParcelMediaCommandList([PARCEL_MEDIA_COMMAND_URL, PARCEL_MEDIA_COMMAND_PLAY]);', 'llParcelMediaCommandList', 'PARCEL_MEDIA_COMMAND_PLAY', 'PARCEL_MEDIA_COMMAND_URL'],
  ])('warns for %s', async (call, fn, constant, rule) => {
    quiet()
    await run(call)
    expect(warnings()).toEqual([`rules.lsl:3: ${fn} reads ${constant} as a value of ${rule}, not as a rule; ${rule} may be missing a value`])
  })

  it('reads PRIM_TYPE by its shape', async () => {
    quiet()
    await run(`llSetPrimitiveParams([PRIM_TYPE, PRIM_TYPE_SCULPT, "k", PRIM_SIZE, PRIM_GLOW, 0, 1.0]);
llSetPrimitiveParams([PRIM_TYPE, PRIM_TYPE_SCULPT, "k", PRIM_SCULPT_TYPE_SPHERE, PRIM_SIZE, <1, 1, 1>]);`)
    expect(warnings()).toEqual(['rules.lsl:3: llSetPrimitiveParams reads PRIM_SIZE as a value of PRIM_TYPE, not as a rule; PRIM_TYPE may be missing a value'])
  })

  it.each([
    'llRezObjectWithParams("payload", [12345, REZ_VEL, <1, 0, 0>, REZ_FLAGS, 3]);',
    'llRezObjectWithParams("payload", ["x", REZ_VEL, <1, 0, 0>, REZ_FLAGS, 3]);',
    'llSetPrimitiveParams(["x", PRIM_SIZE, PRIM_NAME, "n"]);',
    'llSetPrimitiveParams([12345, PRIM_SIZE, PRIM_NAME, "n"]);',
    'llSetPrimitiveParams([9.0, PRIM_SIZE, PRIM_NAME, "n"]);',
    'list l = llGetPrimitiveParams([12345, PRIM_COLOR, PRIM_SIZE]);',
    'list l = llGetPrimitiveParams([PRIM_COLOR, "bad", PRIM_COLOR, PRIM_SIZE]);',
    'llSetPrimitiveParams([PRIM_GLOW, -1, 2.0, PRIM_COLOR, -1, <1, 0, 0>, PRIM_SIZE]);',
    'llRezObjectWithParams("payload", [REZ_PARAM, "x", REZ_VEL, <1, 0, 0>, REZ_FLAGS, 3]);',
    'llParticleSystem([0.0, PSYS_SRC_PATTERN]);',
    'list l = llCastRay(ZERO_VECTOR, <0, 0, 1>, [12345, 0, RC_MAX_HITS, RC_REJECT_TYPES]);',
    'llSetPrimMediaParams(0, [99, 0, PRIM_MEDIA_AUTO_PLAY, PRIM_MEDIA_CURRENT_URL]);',
    'llSetLinkGLTFOverrides(LINK_THIS, 0, [12345, 0, OVERRIDE_GLTF_BASE_ALPHA, OVERRIDE_GLTF_METALLIC_FACTOR]);',
  ])('stops where the function stops reading: %s', async (call) => {
    quiet()
    await run(call)
    expect(warnings()).toEqual([])
  })

  it('reads on past a value llHTTPRequest skips', async () => {
    quiet()
    await run('llHTTPRequest("https://example.com", ["x", HTTP_CUSTOM_HEADER, "X-A", HTTP_METHOD, "POST"], "");')
    expect(warnings()).toEqual([
      'rules.lsl:3: llHTTPRequest reads HTTP_METHOD as a value of HTTP_CUSTOM_HEADER, not as a rule; HTTP_CUSTOM_HEADER may be missing a value',
    ])
  })

  it('follows a global list and a constant added with +=', async () => {
    quiet()
    await run('llRezObjectWithParams("payload", G);\nlist l = [REZ_VEL, ZERO_VECTOR]; l += REZ_FLAGS; l += 3;\nllRezObjectWithParams("payload", l);', undefined, 'list G = [REZ_VEL, <1, 0, 0>, REZ_FLAGS, 3];')
    expect(warnings()).toEqual([
      'rules.lsl:1: llRezObjectWithParams reads REZ_FLAGS as a value of REZ_VEL, not as a rule; REZ_VEL may be missing a value',
      'rules.lsl:4: llRezObjectWithParams reads REZ_FLAGS as a value of REZ_VEL, not as a rule; REZ_VEL may be missing a value',
    ])
  })

  it('follows a constant added in front of a list', async () => {
    quiet()
    await run('llRezObjectWithParams("payload", [REZ_VEL, <1, 0, 0>] + (REZ_FLAGS + [3]));')
    expect(warnings()).toEqual([
      'rules.lsl:3: llRezObjectWithParams reads REZ_FLAGS as a value of REZ_VEL, not as a rule; REZ_VEL may be missing a value',
    ])
  })

  it('is silent with allow', async () => {
    quiet()
    await run(MISSING_VEL, 'allow')
    expect(warnings()).toEqual([])
  })

  it('fails the call with the same message with throw', async () => {
    quiet()
    await expect(run(MISSING_VEL, 'throw')).rejects.toThrow(VEL_MESSAGE)
    expect(warnings()).toEqual([])
  })
})

// The example from the issue still rezzes as Second Life rezzes it: REZ_FLAGS and the flags fill
// REZ_VEL's local and inherit slots, so no flags are set and the velocity is not applied.
describe('run-time result', () => {
  async function rez(rules: string) {
    const world = new World()
    world.addRegion('rez region', { x: 0, y: 0 })
    const object = (await loadLinkset({ prims: [{ name: 'payload', scripts: [{ name: 'child', source: { source: `
      integer physical; vector vel;
      default { on_rez(integer p) { physical = llGetStatus(STATUS_PHYSICS); vel = llGetVel(); } }` } }] }] })).linkset
    const item = makeInventoryItem({ name: 'payload', type: InventoryType.OBJECT })
    Object.assign(item, { object })
    const rezzer = await loadLinkset({ world, region: 'rez region', position: { x: 100, y: 100, z: 30 }, prims: [{
      name: 'rezzer', inventory: [item], scripts: [{ name: 'parent', source: { source: `
        integer flags; vector f = <1, 0, 0>; float vel = 10;
        default { state_entry() { flags = REZ_FLAG_TEMP | REZ_FLAG_PHYSICAL; llRezObjectWithParams("payload", [REZ_POS, llGetPos() + f * 3, FALSE, TRUE, ${rules}]); } }
      ` } }],
    }] })
    rezzer.scripts['parent']!.start()
    const child = world.linksets[1]!
    const script = child.allScripts()[0]!
    return { physical: script.global('physical'), temp: Number(child.prims[0]!.params.tempOnRez), vel: script.global('vel') }
  }

  it.each([
    ['REZ_VEL, f * vel, REZ_FLAGS, flags', { physical: 0, temp: 0, vel: { x: 0, y: 0, z: 0 } }, 1],
    ['REZ_VEL, f * vel, FALSE, FALSE, REZ_FLAGS, flags', { physical: 1, temp: 1, vel: { x: 10, y: 0, z: 0 } }, 0],
  ])('rezzes %s as Second Life does', async (rules, expected, warned) => {
    quiet()
    expect(await rez(rules)).toEqual(expected)
    expect(warnings()).toHaveLength(warned)
  })
})

// SLua: rezless reads the tables a script writes for its ll calls before the script runs.
describe('SLua', () => {
  async function load(source: string, swallowedRules?: SwallowedRules) {
    return loadScript({ source, filename: 'rules.luau', ...(swallowedRules ? { swallowedRules } : {}) })
  }
  const message = (line: number) =>
    `rules.luau:${line}: llRezObjectWithParams reads REZ_FLAGS as a value of REZ_VEL, not as a rule; REZ_VEL may be missing a value`

  it('warns for a table written in the call', async () => {
    quiet()
    await load(`ll.RezObjectWithParams("payload", {
  REZ_POS, ll.GetPos(), false, true,
  REZ_VEL, vector(10, 0, 0),
  REZ_FLAGS, bit32.bor(REZ_FLAG_TEMP, REZ_FLAG_PHYSICAL),
})`)
    expect(warnings()).toEqual([message(4)])
  })

  it('warns for a table held in a local first, and through llcompat', async () => {
    quiet()
    await load(`local rules = {REZ_VEL, vector(10, 0, 0),
  REZ_FLAGS, 3}
ll.RezObjectWithParams("payload", rules)
llcompat.SetPrimitiveParams({PRIM_COLOR, -1, vector(1, 0, 0), PRIM_GLOW, -1, 0.5})`)
    expect(warnings()).toEqual([
      message(2),
      'rules.luau:4: llSetPrimitiveParams reads PRIM_GLOW as a value of PRIM_COLOR, not as a rule; PRIM_COLOR may be missing a value',
    ])
  })

  it.each([
    ['the rule given all its values', 'll.RezObjectWithParams("p", {REZ_VEL, vector(1, 0, 0), false, false, REZ_FLAGS, 3})'],
    ['a literal, true or a variable in the slot', 'local v = 1\nll.RezObjectWithParams("p", {REZ_VEL, vector(1, 0, 0), 1, true, REZ_VEL, vector(1, 0, 0), v, v})'],
    ['a constant of another family', 'll.RezObjectWithParams("p", {REZ_VEL, vector(1, 0, 0), PRIM_TYPE_BOX, LINK_THIS})'],
    ['a number too large for a float', 'll.SetPrimitiveParams({PRIM_GLOW, 0, 1e999})'],
    ['a rule after a float the call refuses', 'll.RezObjectWithParams("p", {REZ_PARAM, 1.5, REZ_VEL, vector(1, 0, 0), REZ_FLAGS, 3})'],
    ['a table with a [key] = value item', 'll.SetPrimitiveParams({PRIM_COLOR, -1, vector(1, 0, 0), PRIM_GLOW, [4] = 1})'],
    ['a local the script changes', 'local t = {REZ_VEL, vector(1, 0, 0), REZ_FLAGS, 3}\nt[3] = false\nll.RezObjectWithParams("p", t)'],
    ['a local the script hands to another function', 'local t = {REZ_VEL, vector(1, 0, 0), REZ_FLAGS}\ntable.insert(t, 3, true)\nll.RezObjectWithParams("p", t)'],
    ['a rule the walk can only read at run time', 'local r = REZ_VEL\nll.RezObjectWithParams("p", {r, vector(1, 0, 0), REZ_FLAGS, 3})'],
  ])('says nothing for %s', async (_, source) => {
    quiet()
    await load(source)
    expect(warnings()).toEqual([])
  })

  it('reads negative numbers and stops at a value it cannot know', async () => {
    quiet()
    await load(`print(ll.DumpList2String({PRIM_SIZE, PRIM_NAME}, ","))
ll.SetPrimitiveParams({PRIM_GLOW, -1, 0.5, PRIM_SIZE, PRIM_NAME, "x"})
ll.SetPrimitiveParams({PRIM_TYPE, ll.GetPrimitiveParams({PRIM_TYPE})[1], PRIM_SIZE})`)
    expect(warnings()).toEqual([
      'rules.luau:2: llSetPrimitiveParams reads PRIM_NAME as a value of PRIM_SIZE, not as a rule; PRIM_SIZE may be missing a value',
    ])
  })

  it('is silent with allow and fails the load with throw', async () => {
    quiet()
    const source = 'll.RezObjectWithParams("p", {REZ_VEL, vector(1, 0, 0), REZ_FLAGS, 3})'
    await load(source, 'allow')
    expect(warnings()).toEqual([])
    await expect(load(source, 'throw')).rejects.toThrow(message(1))
  })
})
