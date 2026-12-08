import type { BuiltinImpl } from '../runtime.js'
import * as agents from './agents.js'
import * as animation from './animation.js'
import * as attachments from './attachments.js'
import * as base64 from './base64.js'
import * as camera from './camera.js'
import * as chat from './chat.js'
import * as collision from './collision.js'
import * as controls from './controls.js'
import * as damage from './damage.js'
import * as dataserver from './dataserver.js'
import * as detected from './detected.js'
import * as dialog from './dialog.js'
import * as email from './email.js'
import * as environment from './environment.js'
import * as experience from './experience.js'
import * as gameControl from './game-control.js'
import * as give from './give.js'
import * as ground from './ground.js'
import * as hash from './hash.js'
import * as http from './http.js'
import * as identity from './identity.js'
import * as inventory from './inventory.js'
import * as json from './json.js'
import * as land from './land.js'
import * as linkInfo from './link-info.js'
import * as linked from './linked.js'
import * as links from './links.js'
import * as linksetdata from './linksetdata.js'
import * as listen from './listen.js'
import * as lists from './lists.js'
import * as math from './math.js'
import * as media from './media.js'
import * as memory from './memory.js'
import * as motion from './motion.js'
import * as notecardSearch from './notecard-search.js'
import * as objectAnimation from './object-animation.js'
import * as objectReads from './object-reads.js'
import * as object from './object.js'
import * as particles from './particles.js'
import * as pathfinding from './pathfinding.js'
import * as permissions from './permissions.js'
import * as physics from './physics.js'
import * as primAccessors from './prim-accessors.js'
import * as primParams from './prim-params.js'
import * as raycast from './raycast.js'
import * as region from './region.js'
import * as remoteLoad from './remote-load.js'
import * as rez from './rez.js'
import * as rsa from './rsa.js'
import * as scriptControl from './script-control.js'
import * as sensor from './sensor.js'
import * as sit from './sit.js'
import * as sound from './sound.js'
import * as strings from './strings.js'
import * as targets from './targets.js'
import * as time from './time.js'
import * as vehicles from './vehicles.js'
import * as viewer from './viewer.js'

function collectBuiltins(modules: ReadonlyArray<Record<string, unknown>>): Readonly<Record<string, BuiltinImpl>> {
  const out: Record<string, BuiltinImpl> = {}
  for (const mod of modules) {
    for (const [name, value] of Object.entries(mod)) {
      if (!name.startsWith('ll') || typeof value !== 'function') continue
      if (Object.hasOwn(out, name)) throw new Error(`Duplicate builtin export: ${name}`)
      out[name] = value as BuiltinImpl
    }
  }
  return out
}

export const REAL_BUILTINS: Readonly<Record<string, BuiltinImpl>> = collectBuiltins([
  agents, animation, attachments, base64, camera, chat, collision, controls, damage, dataserver,
  detected, dialog, email, environment, experience, gameControl, give, ground, hash, http,
  identity, inventory, json, land, linkInfo, linked, links, linksetdata, listen, lists,
  math, media, memory, motion, notecardSearch, objectAnimation, objectReads, object, particles, pathfinding,
  permissions, physics, primAccessors, primParams, raycast, region, remoteLoad, rez, rsa, scriptControl,
  sensor, sit, sound, strings, targets, time, vehicles, viewer,
])
