import { describe, expect, it } from 'vitest'
import { BUILT_IN_ANIMATIONS } from '../src/builtins/animation.js'
import { ONE_SHOT_FRAMES } from '../src/builtins/animation-lengths.js'

// In-world: a worn probe started each built-in by name and read
// llGetAnimationList(llGetOwner()) on a 0.01 s timer until the UUID left the
// list or 30 s passed, 17 names at a time, with the avatar standing still and
// no AO -> one-shots left after the lengths below, loops stayed 30 s
// (Aditi, SLua Tideland, LSL Mono and SLua, two runs each, 2026-12-21).
// Runs differed by up to a few frames per batch; each length is the shortest
// run, in 1/45 s frames.
const MEASURED: Record<string, number> = {
  angry_fingerwag: 105,
  angry_tantrum: 109,
  backflip: 58,
  blowkiss: 100,
  bow: 100,
  brush: 79,
  clap: 86,
  courtbow: 126,
  dance1: 135,
  dance2: 175,
  dance3: 64,
  dance4: 96,
  dance5: 64,
  dance6: 162,
  dance7: 177,
  dance8: 133,
  drink: 132,
  express_afraid: 123,
  express_afraid_emote: 73,
  express_anger: 112,
  express_anger_emote: 73,
  express_bored: 235,
  express_bored_emote: 73,
  express_cry: 259,
  express_cry_emote: 73,
  express_disdain: 72,
  express_embarrased: 145,
  express_embarrassed_emote: 72,
  express_frown: 72,
  express_kiss: 72,
  express_laugh: 178,
  express_laugh_emote: 72,
  express_open_mouth: 72,
  express_repulsed: 119,
  express_repulsed_emote: 72,
  express_sad: 291,
  express_sad_emote: 72,
  express_shrug: 82,
  express_shrug_emote: 72,
  express_smile: 72,
  express_surprise: 84,
  express_surprise_emote: 72,
  express_tongue_out: 73,
  express_toothsmile: 73,
  express_wink: 110,
  express_wink_emote: 73,
  express_worry: 174,
  express_worry_emote: 73,
  fist_pump: 96,
  hello: 76,
  impatient: 207,
  jumpforjoy: 71,
  kick_roundhouse_r: 68,
  kissmybutt: 120,
  land: 27,
  laugh_short: 99,
  musclebeach: 217,
  no_head: 104,
  no_unhappy: 99,
  nyanya: 94,
  peace: 87,
  point_me: 108,
  point_you: 120,
  prejump: 26,
  punch_l: 57,
  punch_onetwo: 80,
  punch_r: 56,
  rps_countdown: 80,
  rps_paper: 87,
  rps_rock: 87,
  rps_scissors: 87,
  salute: 82,
  shoot_l_bow: 73,
  shout: 190,
  smoke_idle: 118,
  smoke_inhale: 118,
  smoke_throw_down: 207,
  snapshot: 55,
  soft_land: 60,
  standup: 118,
  stretch: 568,
  sword_strike_r: 63,
  talk: 70,
  throw_r: 104,
  tryon_shirt: 221,
  turnback_180: 75,
  whisper: 72,
  whistle: 72,
  wink_hollywood: 109,
  yes_happy: 76,
  yes_head: 88,
  yoga_float: 292,
}

// In-world: same probe -> still listed after 30 s. stand_1 to stand_4 left
// at times that changed from run to run (0.27 s to 19 s, or not at all), so
// they keep playing until stopped.
const LOOPED = [
  'aim_l_bow', 'aim_r_bazooka', 'aim_r_handgun', 'aim_r_rifle', 'away', 'busy', 'crouch',
  'crouchwalk', 'dead', 'falldown', 'female_walk', 'fly', 'flyslow', 'hold_l_bow',
  'hold_r_bazooka', 'hold_r_handgun', 'hold_r_rifle', 'hold_throw_r', 'hover', 'hover_down',
  'hover_up', 'jump', 'motorcycle_sit', 'run', 'sit', 'sit_female', 'sit_generic', 'sit_ground',
  'sit_ground_constrained', 'sit_to_stand', 'sleep', 'stand', 'stand_1', 'stand_2', 'stand_3',
  'stand_4', 'stride', 'surf', 'turn_180', 'turnleft', 'turnright', 'type', 'walk'
]

describe('built-in animation lengths', () => {
  it('match the in-world lengths of the one-shots', () => {
    expect(Object.fromEntries(ONE_SHOT_FRAMES)).toEqual(MEASURED)
  })

  it('class every built-in as one-shot or looped', () => {
    expect([...Object.keys(MEASURED), ...LOOPED].sort()).toEqual([...BUILT_IN_ANIMATIONS.keys()].sort())
  })
})
