import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { InventoryType, loadLinkset, makeInventoryItem, World } from '@rezless/vitest'
import type { Linkset, Prim, Script, Vector, WorldAvatar } from '@rezless/vitest'

export const OWNER = '00000000-0000-4000-8000-00000000a0a0'

export const LINE = {
  walk1: 1, run: 3, crouchWalk: 5, fly: 7, turnLeft: 9, turnRight: 11, jump: 13, hoverUp: 15, crouch: 17,
  hoverDown: 19, stand1: 21, stand2: 23, stand3: 25, stand4: 27, stand5: 29, hover: 31, sit1: 33, preJump: 35,
  fallDown: 37, land: 39, standUp: 41, flySlow: 43, groundSit1: 45, tread: 47, swim: 49, swimUp: 51, swimDown: 53,
  walk2: 55, walk3: 57, walk4: 59, walk5: 61, sit2: 63, sit3: 65, sit4: 67, sit5: 69, groundSit2: 71,
  groundSit3: 73, groundSit4: 75, groundSit5: 77,
} as const

export const FILLED: Partial<Record<keyof typeof LINE, string>> = {
  walk1: 'dance1', run: 'dance2', crouchWalk: 'dance3', fly: 'dance4', turnLeft: 'dance5', turnRight: 'dance6',
  jump: 'dance7', hoverUp: 'dance8', crouch: 'backflip', hoverDown: 'bow', stand1: 'clap', stand2: 'courtbow',
  stand3: 'drink', stand4: 'hello', stand5: 'peace|point_me', hover: 'salute', sit1: 'sit_female', preJump: 'shout',
  fallDown: 'stretch', land: 'yoga_float', standUp: 'whistle', flySlow: 'yes_happy', groundSit1: 'sleep',
  tread: 'surf', swim: 'musclebeach', swimUp: 'jumpforjoy', swimDown: 'dead', walk2: 'kick_roundhouse_r',
  walk3: 'nyanya', sit2: 'motorcycle_sit', sit3: 'express_embarrassed_emote', groundSit2: 'smoke_idle',
}

export const SLOT_LINES: readonly number[] = [
  45, 33, 1, 17, 5, 39, 41, 37, 19, 15, 43, 7, 31, 13, 35, 3, 11, 9, 1, 39, 21,
  23, 25, 27, 29, 47, 49, 51, 53, 55, 57, 59, 61, 63, 65, 67, 69, 71, 73, 75, 77,
]

const ANIMATIONS: Record<string, string> = {
  aim_r_handgun: '3147d815-6338-b932-f011-16b56d9ac18b',
  backflip: 'c4ca6188-9127-4f31-0158-23c4e2f93304',
  bow: '82e99230-c906-1403-4d9c-3889dd98daba',
  clap: '9b0c1c4e-8ac7-7969-1494-28c874c4f668',
  courtbow: '9ba1c942-08be-e43a-fb29-16ad440efc50',
  dance1: 'b68a3d7c-de9e-fc87-eec8-543d787e5b0d',
  dance2: '928cae18-e31d-76fd-9cc9-2f55160ff818',
  dance3: '30047778-10ea-1af7-6881-4db7a3a5a114',
  dance4: '951469f4-c7b2-c818-9dee-ad7eea8c30b7',
  dance5: '4bd69a1d-1114-a0b4-625f-84e0a5237155',
  dance6: 'cd28b69b-9c95-bb78-3f94-8d605ff1bb12',
  dance7: 'a54d8ee2-28bb-80a9-7f0c-7afbbe24a5d6',
  dance8: 'b0dc417c-1f11-af36-2e80-7e7489fa7cdc',
  dead: '57abaae6-1d17-7b1b-5f98-6d11a6411276',
  drink: '0f86e355-dd31-a61c-fdb0-3a96b9aad05f',
  express_embarrassed_emote: '0b8c8211-d78c-33e8-fa28-c51a9594e424',
  hello: '9b29cd61-c45b-5689-ded2-91756b8d76a9',
  jumpforjoy: '709ea28e-1573-c023-8bf8-520c8bc637fa',
  kick_roundhouse_r: '49aea43b-5ac3-8a44-b595-96100af0beda',
  motorcycle_sit: '08464f78-3a8e-2944-cba5-0c94aff3af29',
  musclebeach: '315c3a41-a5f3-0ba4-27da-f893f769e69b',
  nyanya: 'f061723d-0a18-754f-66ee-29a44795a32f',
  peace: 'b312b10e-65ab-a0a4-8b3c-1326ea8e3ed9',
  point_me: '17c024cc-eef2-f6a0-3527-9869876d7752',
  salute: 'cd7668a6-7011-d7e2-ead8-fc69eff1a104',
  shout: '6bd01860-4ebd-127a-bb3d-d1427e8e0c42',
  sit_female: 'b1709c8d-ecd3-54a1-4f28-d55ac0840782',
  sit: '1a5fe8ac-a804-8a5d-7cbd-56bd83184568',
  sleep: 'f2bed5f9-9d44-39af-b0cd-257b2a17fe40',
  smoke_idle: 'd2f2ee58-8ad1-06c9-d8d3-3827ba31567a',
  stretch: '80700431-74ec-a008-14f8-77575e73693f',
  surf: '41426836-7437-7e89-025d-0aa4d10f1d69',
  walk: '6ed24bd8-91aa-4b12-ccc7-c97c857ab4e0',
  whistle: 'b1ed7982-c68e-a982-7561-52a88a5298c0',
  wink_hollywood: 'c0c4030f-c02b-49de-24ba-2331f43fe41c',
  yes_head: '15dd911d-be82-2856-26db-27659b142875',
  yes_happy: 'b8c8b2a3-9008-1771-3bfc-90924955ab2d',
  yoga_float: '42ecd00b-9947-a97c-400a-bbc9174c7aeb',
}

export function animKey(name: string) {
  const key = ANIMATIONS[name.toLowerCase()]
  if (!key) throw new Error(`animKey: no pinned UUID for '${name}'`)
  return key
}

const vendorDir = new URL('./zhaoii/', import.meta.url)
const vendoredPath = (path: string) => fileURLToPath(new URL(path, vendorDir))
const vendoredLines = (path: string) => readFileSync(vendoredPath(path), 'utf8').replace(/\n$/, '').split('\n')

const EMPTY = vendoredLines('Empty')

export function filledCard(fill = FILLED) {
  const card = [...EMPTY]
  for (const [slot, name] of Object.entries(fill)) card[LINE[slot as keyof typeof LINE]] = name
  return card
}

type ButtonName = 'Load' | 'Sit' | 'Walk' | 'GroundSit' | 'NextStand' | 'SitOnOff' | 'MenuHide'

const BUTTONS: ReadonlyArray<{ name: ButtonName, folder: string, script: string, textures: string[] }> = [
  { name: 'Load', folder: 'buttonLoad', script: 'Button Handler', textures: ['load'] },
  { name: 'Sit', folder: 'buttonSit', script: 'Button Handler', textures: ['sit'] },
  { name: 'Walk', folder: 'buttonWalk', script: 'Button Handler', textures: ['walk'] },
  { name: 'GroundSit', folder: 'buttonGsit', script: 'Button Handler', textures: ['gsit'] },
  { name: 'NextStand', folder: 'buttonNextStand', script: 'Button Handler', textures: ['nextstand'] },
  { name: 'SitOnOff', folder: 'buttonSitOnOff', script: 'Button Handler SitOnOff', textures: ['siton', 'sitoff'] },
  { name: 'MenuHide', folder: 'buttonMenuHide', script: 'Button Handler MenuHide', textures: ['menu', 'hide'] },
]

const ROOT_SCRIPTS = ['ZHAOII Main Animation Overrider', 'Cache', 'Button Handler OnOff', 'Position Handler']

function itemKey(seed: string) {
  const h = createHash('sha256').update(seed).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
}

const texture = (prim: string, name: string) =>
  makeInventoryItem({ name, type: InventoryType.TEXTURE, key: itemKey(`zhaoii/${prim}/${name}`) })
const notecard = (prim: string, name: string, notecardLines: string[]) =>
  makeInventoryItem({ name, type: InventoryType.NOTECARD, key: itemKey(`zhaoii/${prim}/${name}`), notecardLines })

const STEP_MS = 22

export interface Hud {
  world: World
  avatar: WorldAvatar
  linkset: Linkset
  root: Prim
  buttons: Record<ButtonName, Prim>
  main: Script
  cache: Script
  onOff: Script
  groundStart: { dialog: Script['dialogs'][number] | undefined, chat: string[], positions: Record<string, Vector>, clock: number }
  playing(): string[]
  ownerSaid(): string[]
  mark(): number
  saidSince(mark: number): string[]
  touch(button: keyof Hud['buttons'] | 'root', by?: { key: string, name: string }): void
  answer(text: string): void
  startLoad(name: string): void
  loadCard(name: string): void
  until(predicate: () => boolean, maxMs: number): void
  after(ms: number): void
  detach(): void
  wear(): void
  rewear(): void
}

export async function loadHud(opts: {
  cards?: Record<string, string[]>
  attachPoint?: number
  ground?: number
  water?: number
  avatarPosition?: Vector
} = {}): Promise<Hud> {
  const cards = opts.cards ?? { Default: filledCard(), Empty: [...EMPTY] }
  const attachPoint = opts.attachPoint ?? 31
  const avatarPosition = opts.avatarPosition ?? { x: 128, y: 128, z: 22.975 }
  const region = 'home'

  const world = new World()
  world.addRegion(region, { x: 0, y: 0 }, { ground: opts.ground ?? 22, water: opts.water ?? 20 })
  const avatar = world.addAvatar({ region, key: OWNER, username: 'zhaoii.owner', position: avatarPosition })

  const script = (name: string, path: string) => ({ name, stubs: 'throw' as const, source: vendoredPath(path) })
  const layouts = BUTTONS.map(b => vendoredLines(`${b.folder}/layout`))
  const loaded = await loadLinkset({
    world, region, owner: OWNER,
    position: { x: avatarPosition.x + 1, y: avatarPosition.y, z: avatarPosition.z },
    prims: [
      {
        name: 'ZHAOII',
        scripts: ROOT_SCRIPTS.map(name => script(name, `${name}.lsl`)),
        inventory: [
          ...Object.entries(cards).map(([name, lines]) => notecard('ZHAOII', name, lines)),
          texture('ZHAOII', 'on'),
          texture('ZHAOII', 'off'),
        ],
      },
      ...BUTTONS.map((b, i) => ({
        name: b.name,
        scripts: [script(b.script, `${b.folder}/${b.script}.lsl`)],
        inventory: [notecard(b.name, 'layout', layouts[i]!), ...b.textures.map(t => texture(b.name, t))],
      })),
    ],
  })

  let linkset = loaded.linkset
  const after = (ms: number) => linkset.advanceTime(ms)
  const until = (predicate: () => boolean, maxMs: number) => {
    const deadline = linkset.clock.now + maxMs
    while (!predicate()) {
      if (linkset.clock.now >= deadline) throw new Error(`until: not met within ${maxMs} ms`)
      linkset.advanceTime(STEP_MS)
    }
  }
  const quiet = () => {
    const scripts = linkset.allScripts()
    return scripts.every(s => s.wakeAt === undefined) &&
      linkset.clock.pendingEvents().every(e => e.event === 'timer' || !scripts.includes(e.target as Script))
  }

  const groundButtons = BUTTONS.map((b, i) => loaded.scriptsByPrim[i + 1]![b.script]!)
  linkset.startAll()
  until(() => quiet() && groundButtons.every((s, i) =>
    s.dataserverRequests.length === layouts[i]!.length + 1 && s.dataserverRequests.every(r => r.fulfilled)), 10_000)

  const chatOf = (scripts: Script[], filter: (c: Script['chat'][number]) => boolean, from: number[] = []) =>
    scripts.flatMap(s => s.chat.slice(from[scripts.indexOf(s)] ?? 0).filter(filter))
      .sort((a, b) => a.time - b.time)
      .map(c => c.text)
  const groundOnOff = loaded.scriptsByPrim[0]!['Button Handler OnOff']!
  const groundStart = {
    dialog: groundOnOff.dialogs[0],
    chat: chatOf(linkset.allScripts(), () => true),
    positions: Object.fromEntries(linkset.prims.map(p => [p.name, { ...p.params.position }])),
    clock: linkset.clock.now,
  }

  const worn = linkset.copy({ world, region, owner: OWNER })
  for (const s of worn.allScripts()) s.queueRez()
  linkset.remove()
  linkset = worn

  const root = linkset.prims[0]!
  const primNamed = (name: string) => linkset.prims.find(p => p.name === name)!
  const scriptIn = (prim: Prim, name: string) => prim.scripts.find(s => s.scriptName === name)!
  const buttons = Object.fromEntries(BUTTONS.map(b => [b.name, primNamed(b.name)])) as Record<ButtonName, Prim>
  const main = scriptIn(root, 'ZHAOII Main Animation Overrider')
  const cache = scriptIn(root, 'Cache')
  const onOff = scriptIn(root, 'Button Handler OnOff')
  const position = scriptIn(root, 'Position Handler')
  const menuHide = scriptIn(buttons.MenuHide, 'Button Handler MenuHide')

  const isOwnerSay = (c: Script['chat'][number]) => c.type === 'ownerSay'
  const ownerSaid = () => chatOf(linkset.allScripts(), isOwnerSay)
  const marks: number[][] = []
  const mark = () => marks.push(linkset.allScripts().map(s => s.chat.length)) - 1
  const saidSince = (m: number) => chatOf(linkset.allScripts(), isOwnerSay, marks[m])

  const touch = (button: ButtonName | 'root', by = { key: avatar.key, name: avatar.name }) => {
    const prim = button === 'root' ? root : buttons[button]
    linkset.touch(prim.linkNumber, { avatar: by })
  }

  let lastAnswered = -1
  const answer = (text: string) => {
    const fresh = () => {
      const last = onOff.dialogs.length - 1
      return last > lastAnswered && !onOff.dialogs[last]!.answered ? last : -1
    }
    until(() => fresh() !== -1, 5_000)
    lastAnswered = fresh()
    onOff.answerDialog(text, { dialog: onOff.dialogs[lastAnswered]! })
  }
  const startLoad = (name: string) => {
    touch('Load')
    answer(name)
  }
  const loadCard = (name: string) => {
    const m = mark()
    startLoad(name)
    const finished = () => saidSince(m).find(l => l.startsWith('Finished reading notecard') || l.startsWith('Finished loading cached notecard'))
    until(() => finished() !== undefined, 30_000)
    if (finished()!.startsWith('Finished reading notecard')) {
      until(() => saidSince(m).some(l => l.startsWith('Cached notecard for future use')), 5_000)
    }
    linkset.settle([main, cache, onOff])
  }

  const wear = () => {
    const broadcasts = position.linkedMessages.length
    const moves = menuHide.callsOf('llSetPos').length
    const takes = main.callsOf('llTakeControls').length
    linkset.attachToAvatar(OWNER, attachPoint)
    until(() =>
      position.linkedMessages.slice(broadcasts).some(m => m.num === attachPoint) &&
      menuHide.callsOf('llSetPos').length > moves && menuHide.wakeAt === undefined &&
      main.callsOf('llTakeControls').length > takes && main.controls !== null, 2_000)
  }
  const detach = () => {
    linkset.detachFromAvatar()
    const scripts = linkset.allScripts()
    until(() => !linkset.clock.pendingEvents().some(e => e.event === 'attach' && scripts.includes(e.target as Script)), 2_000)
  }
  const rewear = () => {
    detach()
    wear()
  }

  wear()

  return {
    world, avatar, linkset, root, buttons, main, cache, onOff, groundStart,
    playing: () => [...main.getPlayingAnimations(OWNER)],
    ownerSaid, mark, saidSince, touch, answer, startLoad, loadCard, until, after, detach, wear, rewear,
  }
}
