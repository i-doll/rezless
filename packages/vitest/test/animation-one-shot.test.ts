import { describe, it, expect } from 'vitest'
import { addScript, loadScript, PERMISSION_OVERRIDE_ANIMATIONS, PERMISSION_TRIGGER_ANIMATION } from '../src/index.js'

// https://wiki.secondlife.com/wiki/LlStartAnimation
// https://wiki.secondlife.com/wiki/LlGetAnimationList
// In-world: a worn probe started each built-in by name and read
// llGetAnimationList(llGetOwner()) on a 0.01 s timer until it left or 30 s
// passed (Aditi, SLua Tideland, LSL Mono and SLua, two runs each,
// 2026-12-21). Lengths are in 1/45 s frames.
const ONE_SHOT_FRAMES: Record<string, number> = {
  'angry_fingerwag': 105,
  'angry_tantrum': 109,
  'backflip': 58,
  'blowkiss': 100,
  'bow': 100,
  'brush': 79,
  'clap': 86,
  'courtbow': 126,
  'dance1': 135,
  'dance2': 175,
  'dance3': 64,
  'dance4': 96,
  'dance5': 64,
  'dance6': 162,
  'dance7': 177,
  'dance8': 133,
  'drink': 132,
  'express_afraid': 123,
  'express_afraid_emote': 73,
  'express_anger': 112,
  'express_anger_emote': 73,
  'express_bored': 235,
  'express_bored_emote': 73,
  'express_cry': 259,
  'express_cry_emote': 73,
  'express_disdain': 72,
  'express_embarrased': 145,
  'express_embarrassed_emote': 72,
  'express_frown': 72,
  'express_kiss': 72,
  'express_laugh': 178,
  'express_laugh_emote': 72,
  'express_open_mouth': 72,
  'express_repulsed': 119,
  'express_repulsed_emote': 72,
  'express_sad': 291,
  'express_sad_emote': 72,
  'express_shrug': 82,
  'express_shrug_emote': 72,
  'express_smile': 72,
  'express_surprise': 84,
  'express_surprise_emote': 72,
  'express_tongue_out': 73,
  'express_toothsmile': 73,
  'express_wink': 110,
  'express_wink_emote': 73,
  'express_worry': 174,
  'express_worry_emote': 73,
  'fist_pump': 96,
  'hello': 76,
  'impatient': 207,
  'jumpforjoy': 71,
  'kick_roundhouse_r': 68,
  'kissmybutt': 120,
  'land': 27,
  'laugh_short': 99,
  'musclebeach': 217,
  'no_head': 104,
  'no_unhappy': 99,
  'nyanya': 94,
  'peace': 87,
  'point_me': 108,
  'point_you': 120,
  'prejump': 26,
  'punch_l': 57,
  'punch_onetwo': 80,
  'punch_r': 56,
  'rps_countdown': 80,
  'rps_paper': 87,
  'rps_rock': 87,
  'rps_scissors': 87,
  'salute': 82,
  'shoot_l_bow': 73,
  'shout': 190,
  'smoke_idle': 118,
  'smoke_inhale': 118,
  'smoke_throw_down': 207,
  'snapshot': 55,
  'soft_land': 60,
  'standup': 118,
  'stretch': 568,
  'sword_strike_r': 63,
  'talk': 70,
  'throw_r': 104,
  'tryon_shirt': 221,
  'turnback_180': 75,
  'whisper': 72,
  'whistle': 72,
  'wink_hollywood': 109,
  'yes_happy': 76,
  'yes_head': 88,
  'yoga_float': 292
}
const LOOPED = [
  'aim_l_bow', 'aim_r_bazooka', 'aim_r_handgun', 'aim_r_rifle', 'away', 'busy', 'crouch',
  'crouchwalk', 'dead', 'falldown', 'female_walk', 'fly', 'flyslow', 'hold_l_bow',
  'hold_r_bazooka', 'hold_r_handgun', 'hold_r_rifle', 'hold_throw_r', 'hover', 'hover_down',
  'hover_up', 'jump', 'motorcycle_sit', 'run', 'sit', 'sit_female', 'sit_generic', 'sit_ground',
  'sit_ground_constrained', 'sit_to_stand', 'sleep', 'stand', 'stand_1', 'stand_2', 'stand_3',
  'stand_4', 'stride', 'surf', 'turn_180', 'turnleft', 'turnright', 'type', 'walk'
]

const SIM_FRAME_MS = 1000 / 45
const AGENT = '00000000-0000-0000-0000-00000000000a'
const BACKFLIP = 'c4ca6188-9127-4f31-0158-23c4e2f93304'
const DANCE1 = 'b68a3d7c-de9e-fc87-eec8-543d787e5b0d'
const STAND = '2408fe9e-df1d-1d7d-f4ff-1384fa7b350f'
const LAND = '7a17b059-12b2-41b1-570a-186368b6aa6f'
const CLAP = '9b0c1c4e-8ac7-7969-1494-28c874c4f668'
const PREJUMP = '7a4e87fe-de39-6fcb-6223-024b00893244'

async function load() {
  const s = await loadScript({ owner: AGENT, source: `
    list got;
    default {
      state_entry() { llRequestPermissions(llGetOwner(), ${PERMISSION_TRIGGER_ANIMATION | PERMISSION_OVERRIDE_ANIMATIONS}); }
      listen(integer c, string n, key id, string m) {
        list a = llParseString2List(m, [" "], []);
        if (llList2String(a, 0) == "start") llStartAnimation(llList2String(a, 1));
        else if (llList2String(a, 0) == "stop") llStopAnimation(llList2String(a, 1));
        else if (llList2String(a, 0) == "override") llSetAnimationOverride("Standing", llList2String(a, 1));
        got = llGetAnimationList(llGetOwner());
        if (llList2String(a, 0) == "state") got = [llGetAnimation(llGetOwner())];
      }
    }
  ` })
  s.start()
  s.grantPermissions(PERMISSION_TRIGGER_ANIMATION | PERMISSION_OVERRIDE_ANIMATIONS)
  s.setAnimationState(AGENT, 'Standing')
  const say = (msg: string) => {
    s.fire('listen', { channel: 1, name: 'owner', id: AGENT, msg })
    return s.global('got') as string[]
  }
  return { s, say }
}

describe('one-shot built-in animations', () => {
  it('leave the list when their length has passed', async () => {
    for (const [name, frames] of Object.entries(ONE_SHOT_FRAMES)) {
      const { s, say } = await load()
      const base = say('read').length
      expect(say(`start ${name}`), name).toHaveLength(base + 1)
      const end = s.now + frames * SIM_FRAME_MS
      s.advanceTime(end - 1 - s.now)
      expect(say('read'), `${name} before its end`).toHaveLength(base + 1)
      s.advanceTime(1)
      expect(say('read'), `${name} at its end`).toHaveLength(base)
      expect(s.getPlayingAnimations(AGENT), name).toHaveLength(base)
    }
  })

  it('keep looped built-ins playing', async () => {
    for (const name of LOOPED.filter(n => n !== 'stand')) {
      const { s, say } = await load()
      const base = say('read').length
      say(`start ${name}`)
      s.advanceTime(30_000)
      expect(say('read'), name).toHaveLength(base + 1)
    }
  })

  it('end for every script that reads the avatar', async () => {
    const { s, say } = await load()
    const other = await addScript(s.linkset.prims[0]!, { name: 'reader', source: { source: `
      list got;
      default { listen(integer c, string n, key id, string m) { got = llGetAnimationList(llGetOwner()); } }
    ` } })
    say('start backflip')
    s.advanceTime(ONE_SHOT_FRAMES.backflip! * SIM_FRAME_MS)
    other.fire('listen', { channel: 1, name: 'owner', id: AGENT, msg: 'read' })
    expect(other.global('got')).not.toContain(BACKFLIP)
  })

  // In-world: backflip started again 0.71 s in, and dance1 1.5 s in, kept one
  // list entry and left at the end of the first start (backflip 1.29-1.36 s,
  // dance1 3.0-3.07 s), LSL Mono and SLua (Aditi, SLua Tideland, 2026-12-21).
  it('keep their first end when started again while playing', async () => {
    const { s, say } = await load()
    say('start dance1')
    const start = s.now
    s.advanceTime(1500)
    expect(say('start dance1').filter(k => k === DANCE1)).toHaveLength(1)
    s.advanceTime(start + ONE_SHOT_FRAMES.dance1! * SIM_FRAME_MS - 1 - s.now)
    expect(say('read')).toContain(DANCE1)
    s.advanceTime(1)
    expect(say('read')).not.toContain(DANCE1)
  })

  // In-world: backflip started again 2.5 s in, after it had left, came back
  // and left 1.29-1.31 s after the second start (Aditi, SLua Tideland,
  // 2026-12-21).
  it('play their full length again when started after they ended', async () => {
    const { s, say } = await load()
    say('start backflip')
    s.advanceTime(2500)
    expect(say('read')).not.toContain(BACKFLIP)
    expect(say('start backflip')).toContain(BACKFLIP)
    const again = s.now
    s.advanceTime(ONE_SHOT_FRAMES.backflip! * SIM_FRAME_MS - 1)
    expect(say('read')).toContain(BACKFLIP)
    s.advanceTime(again + ONE_SHOT_FRAMES.backflip! * SIM_FRAME_MS - s.now)
    expect(say('read')).not.toContain(BACKFLIP)
  })

  // In-world: dance1 stopped 0.51 s in was gone by the next timer read, one
  // frame later (Aditi, SLua Tideland, 2026-12-21).
  it('leave when stopped early and play in full when started again', async () => {
    const { s, say } = await load()
    say('start dance1')
    s.advanceTime(500)
    expect(say('stop dance1')).not.toContain(DANCE1)
    say('start dance1')
    s.advanceTime(ONE_SHOT_FRAMES.dance1! * SIM_FRAME_MS - 1)
    expect(say('read')).toContain(DANCE1)
    s.advanceTime(1)
    expect(say('read')).not.toContain(DANCE1)
  })

  // In-world: a script-started stand stayed 30 s while standing; stopped at
  // 2 s it left the list and started at 4 s it came back (Aditi, 2026-12-21).
  it('keep a script-started stand until a script stops it', async () => {
    const { s, say } = await load()
    say('start stand')
    s.advanceTime(30_000)
    expect(say('read')).toContain(STAND)
    expect(say('stop stand')).not.toContain(STAND)
    expect(say('start stand')).toContain(STAND)
  })

  // In-world: a jump read "Landing" from 2.5 s to 3.2 s; land left the list
  // 0.6 s after Landing began, while llGetAnimation still read "Landing".
  // prejump, standup and soft_land did the same in their states (LSL Mono and
  // SLua, two runs each, Aditi, SLua Tideland, 2026-12-21).
  it('end while the locomotion state that plays them lasts', async () => {
    const { s, say } = await load()
    s.setAnimationState(AGENT, 'Landing')
    const end = s.now + ONE_SHOT_FRAMES.land! * SIM_FRAME_MS
    expect(say('read')).toContain(LAND)
    s.advanceTime(end - 1 - s.now)
    s.setAnimationState(AGENT, 'Landing')
    expect(say('read')).toContain(LAND)
    s.advanceTime(end - s.now)
    expect(say('read')).not.toContain(LAND)
    expect(say('state')).toEqual(['Landing'])
  })

  // In-world: land started as the state turned "Landing" kept one entry and
  // left with the state's own land; prejump started 0.1 s before
  // "PreJumping" left at its own end, not the state's (Aditi, 2026-12-21).
  it('keep the first end when a script and locomotion both start them', async () => {
    const { s, say } = await load()
    say('start prejump')
    s.advanceTime(100)
    s.setAnimationState(AGENT, 'PreJumping')
    expect(say('read').filter(k => k === PREJUMP)).toHaveLength(1)
    s.advanceTime(ONE_SHOT_FRAMES.prejump! * SIM_FRAME_MS - 100)
    expect(say('read')).not.toContain(PREJUMP)
  })

  // In-world: land started as a jump left the ground ended 0.6 s later, and
  // the landing 1.8 s later played it again for its full length
  // (Aditi, 2026-12-21).
  it('play in full when locomotion starts them after a script copy ended', async () => {
    const { s, say } = await load()
    say('start land')
    s.advanceTime(1800)
    expect(say('read')).not.toContain(LAND)
    s.setAnimationState(AGENT, 'Landing')
    s.advanceTime(ONE_SHOT_FRAMES.land! * SIM_FRAME_MS - 1)
    expect(say('read')).toContain(LAND)
    s.advanceTime(1)
    expect(say('read')).not.toContain(LAND)
  })

  // In-world: llSetAnimationOverride("Standing", "clap") while standing listed
  // clap at once and dropped it after 1.91 s, with llGetAnimation still
  // "Standing" (LSL Mono and SLua, two runs each, Aditi, 2026-12-21).
  it('end when an override plays them', async () => {
    const { s, say } = await load()
    expect(say('override clap')).toContain(CLAP)
    const end = s.now + ONE_SHOT_FRAMES.clap! * SIM_FRAME_MS
    s.advanceTime(end - 1 - s.now)
    expect(say('override clap')).toContain(CLAP)
    s.advanceTime(end - s.now)
    expect(say('read')).not.toContain(CLAP)
    expect(say('state')).toEqual(['Standing'])
  })
})
