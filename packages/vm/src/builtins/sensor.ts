import type { BuiltinImpl } from '../runtime.js'
import type { Script } from '../script.js'
import type { DetectedEntry } from './detected.js'
import type { World, WorldEntity } from '../world.js'
import type { Vector } from '../values/types.js'
import { NULL_KEY, ZERO_VECTOR } from '../values/types.js'
import { rotateVector } from '../values/ops.js'
import { isKey } from './helpers.js'

interface Scan {
  name: string
  key: string
  type: number
  radius: number
  arc: number
}
type Found = { distance: number; entry: DetectedEntry }
interface SensorTask {
  q: Scan
  /** Seconds between scans; 0 for a one-shot llSensor. */
  rate: number
  /** Virtual time of the next scan, while one is scheduled. */
  dueAt: number
  /** Time left to the next scan, while the object is in inventory. */
  remainingMs: number
  /** A scan fell due while the script was stopped; it runs when the script starts. */
  missed: boolean
  /** The scheduled scan is one owed from while the script was down. */
  late: boolean
  /** When this repeating sensor last asked the other regions for their targets. */
  askedAt: number | undefined
  /** Their answer, which the next scan reports. */
  answer: Found[] | undefined
  /** The result this sensor last queued, which its next result replaces. */
  waiting: Record<string, unknown> | undefined
  cancel: (() => void) | undefined
}
const sensors = new WeakMap<Script, SensorTask>()

/** `late`: a scan owed from while the script was down comes after the events and the timer tick due now. */
function schedule(script: Script, task: SensorTask, delay: number, late = false): void {
  if (!script.linkset.peers.includes(script.linkset)) {
    task.remainingMs = delay
    task.missed ||= late
    return
  }
  task.dueAt = script.clockView.now + delay
  task.late = late
  task.cancel = script.linkset.clock.scheduleTask(script, task.dueAt, () => {
    task.cancel = undefined
    task.late = false
    if (script.running) run(script, task)
    else task.missed = true
  }, late)
}

function run(script: Script, task: SensorTask): void {
  if (task.rate > 0) schedule(script, task, task.rate * 1000)
  else sensors.delete(script)
  scan(script, task)
}

function register(script: Script, q: Scan, rate: number): void {
  stopSensors(script)
  const task: SensorTask = { q, rate, dueAt: 0, remainingMs: 0, missed: false, late: false, askedAt: undefined, answer: undefined, waiting: undefined, cancel: undefined }
  sensors.set(script, task)
  schedule(script, task, rate * 1000)
}

/** Inventory stops simulator work without discarding the registered scan. */
export function pauseSensors(script: Script): void {
  const task = sensors.get(script)
  if (!task?.cancel) return
  task.cancel()
  task.cancel = undefined
  task.remainingMs = Math.max(0, task.dueAt - script.clockView.now)
}

/** The next scan comes `ms` later, as the rest of a paused script's schedule does. */
export function delaySensors(script: Script, ms: number): void {
  const task = sensors.get(script)
  if (!task?.cancel) return
  task.cancel()
  task.cancel = undefined
  schedule(script, task, task.dueAt + ms - script.clockView.now, task.late)
}

export function resumeSensors(script: Script): void {
  const task = sensors.get(script)
  if (!task || task.cancel) return
  // A scan that fell due while the script was down is due at once.
  const missed = task.missed
  task.missed = false
  schedule(script, task, missed ? 0 : task.remainingMs, missed)
}

/**
 * Keep a scan owed from while the script was down for its start. In-world, a crashed script rezzed
 * by another object scanned behind its on_rez, and its next scans came 7 s and 14 s after on_rez.
 */
export function holdOwedSensor(script: Script): void {
  const task = sensors.get(script)
  if (!task?.cancel || !task.late) return
  task.cancel()
  task.cancel = undefined
  task.late = false
  task.missed = true
}

/** A scan that fell due while the script was stopped runs at the start, and a repeating one starts its interval again. */
export function runMissedSensor(script: Script): void {
  const task = sensors.get(script)
  if (!task?.missed) return
  task.missed = false
  schedule(script, task, 0, true)
}

/** An object saved to inventory keeps its scan and the time left to the next one. */
export function copySensors(from: Script, to: Script): void {
  const task = sensors.get(from)
  if (!task) return
  const copy: SensorTask = { ...task, q: { ...task.q }, askedAt: undefined, cancel: undefined, missed: false, late: false, waiting: undefined }
  sensors.set(to, copy)
  const left = task.cancel ? Math.max(0, task.dueAt - from.clockView.now) : task.remainingMs
  // A scan that fell due while the script was down is due at once.
  const owed = task.missed || task.late
  schedule(to, copy, owed ? 0 : left, owed)
}

/** Reset and state changes discard scans; completed events belong to the event queue. */
export function stopSensors(script: Script): void {
  const task = sensors.get(script)
  task?.cancel?.()
  sensors.delete(script)
}

function query(args: Parameters<BuiltinImpl>[1]): Scan {
  const key = String(args[1])
  return {
    name: String(args[0]),
    key: isKey(key) ? key.toLowerCase() : NULL_KEY,
    type: Number(args[2]), radius: Math.min(Number(args[3]), 96), arc: Number(args[4]),
  }
}

function targets(script: Script): WorldEntity[] {
  const world = script.linkset.world
  // In-world, a sensor found no attachment, and one in an attachment did not find its wearer.
  const wearer = script.linkset.wearer
  const out = [...(world?.objects ?? []), ...(world?.avatars ?? []).filter((avatar) => avatar !== wearer)]
  for (const linkset of script.linkset.peers) {
    if (linkset === script.linkset || linkset.dead || !linkset.prims.length || linkset.attachment) continue
    const root = linkset.prims[0]!
    const scripts = linkset.allScripts().filter((s) => !s.dead)
    const properties = world?.sensorProperties.get(linkset)
    out.push({
      key: root.key, name: root.name, region: linkset.region ?? '',
      position: root.regionPosition(), rotation: root.regionRotation(),
      velocity: properties?.velocity ?? ZERO_VECTOR, owner: linkset.owner,
      group: properties?.group ?? NULL_KEY, physical: (root.statusFlags & 1) !== 0,
      scripted: scripts.length > 0,
      active: properties?.active ?? scripts.some((s) => s.running && (s.timerInterval > 0 || s.wakeAt !== undefined || s.listens.some((l) => l.active))),
    })
  }
  return out
}

/**
 * Targets in other regions, for a repeating sensor. In-world, a scan asked the other regions when it
 * hadn't just had their answer and enough time had passed since it last asked, and the next scan
 * reported the answer: the targets as they were when it asked. llSensor never found them. Gaps of
 * 4.9 s or less never asked and gaps of 5.5 s or more always did; gaps of 5.0 to 5.22 s went either
 * way from one ask to the next, mostly not at 5.1 s and below, so an ask here needs more than 5.1 s.
 */
function acrossBorder(script: Script, task: SensorTask): Found[] {
  if (task.rate <= 0 || !script.linkset.world) return []
  const answer = task.answer
  task.answer = undefined
  const now = script.clockView.now
  // In-world, a copy rezzed from inventory reported the answer its original was owed and asked again on the same scan.
  if (task.askedAt === undefined || (!answer && now - task.askedAt > 5100)) {
    task.askedAt = now
    task.answer = find(script, task.q, true)
  }
  return answer ?? []
}

/** A target's position in the coordinates of region `here`. */
function inRegion(world: World, target: WorldEntity, here: string): Vector {
  const from = world.corner(target.region), to = world.corner(here)
  return { x: target.position.x + from.x - to.x, y: target.position.y + from.y - to.y, z: target.position.z }
}

/** Targets that match the scan, in the sensor's own region or, with `elsewhere`, in the others. */
function find(script: Script, q: Scan, elsewhere: boolean): Found[] {
  const origin = script.host.regionPosition()
  const forward = rotateVector({ x: 1, y: 0, z: 0 }, script.host.regionRotation())
  const world = script.linkset.world
  const group = world?.sensorProperties.get(script.linkset)?.group ?? NULL_KEY
  const here = script.linkset.region ?? ''
  const found: Found[] = []
  for (const target of targets(script)) {
    // DAMAGEABLE matched nothing on the measured Aditi simulator, even with health and handlers.
    if (q.type & 32) continue
    if ((target.region !== here) !== elsewhere) continue
    if (q.key !== NULL_KEY && target.key.toLowerCase() !== q.key) continue
    const avatar = target.username !== undefined
    if (q.name && q.name !== (avatar && (q.type & 16) !== 0 ? target.username : target.name)) continue
    if (avatar) {
      // In-world, AGENT | SCRIPTED found an avatar across the border but not in the sensor's region.
      if (!(q.type & 17) || (q.type & 8 && !elsewhere)) continue
    } else {
      const active = target.physical || target.active
      // In-world, SCRIPTED neither narrowed nor widened a scan of the other regions.
      if (q.type & 8 && !elsewhere) {
        if (!target.scripted || !(active || (q.type & 4))) continue
      } else if (!(q.type & (active ? 2 : 4))) continue
    }
    const position = elsewhere ? inRegion(world!, target, here) : target.position
    const delta: Vector = { x: position.x - origin.x, y: position.y - origin.y, z: position.z - origin.z }
    const distance = Math.hypot(delta.x, delta.y, delta.z)
    if (distance >= q.radius) continue
    if (q.arc > 0 && q.arc < Math.PI && distance > 0) {
      const dot = (delta.x * forward.x + delta.y * forward.y + delta.z * forward.z) / distance
      // Measured at 45 and 90 degrees on Aditi, 2026-10-31.
      if (dot + 0.0001 < Math.cos(q.arc)) continue
    }
    found.push({ distance, entry: {
      key: target.key, name: target.name, owner: target.owner,
      group: Number(target.group === group),
      pos: { ...position }, rot: { ...target.rotation }, vel: { ...target.velocity },
      type: avatar ? 3 : (target.physical ? 2 : 4) | (target.scripted ? 8 : 0),
      linkNumber: 0,
    } })
  }
  return found
}

function scan(script: Script, task: SensorTask): void {
  const q = task.q
  if (script.dead || q.radius <= 0 || q.type === 0) return
  const found = [...find(script, q, false), ...acrossBorder(script, task)]
  const detected = found.sort((a, b) => a.distance - b.distance).slice(0, 32).map((f) => f.entry)
  // Sleeping handlers keep only the latest scan; results already released ahead of it remain.
  const event = detected.length ? 'sensor' : 'no_sensor'
  const payload = { num_detected: detected.length, detected }
  const clock = script.linkset.clock
  const since = script.handlerStartedAt
  const waiting = task.waiting
  // Replaces any queued result from this sensor regardless of kind (e.g. under llMinEventDelay).
  clock.purgeWhere((e) => e.target === script && (since === undefined || clock.heldBack(e, since)) &&
    (e.event === event || (waiting !== undefined && e.payload === waiting)))
  task.waiting = payload
  script.clockView.schedule(script.clockView.now, event, payload)
}

export const llSensor: BuiltinImpl = (ctx, args) => {
  register(ctx.script, query(args), 0)
}

export const llSensorRepeat: BuiltinImpl = (ctx, args) => {
  stopSensors(ctx.script)
  const rate = Number(args[5])
  if (rate < 0) return
  register(ctx.script, query(args), rate)
}

export const llSensorRemove: BuiltinImpl = (ctx) => {
  stopSensors(ctx.script)
  for (const event of ctx.script.linkset.clock.pendingEvents()) {
    if (event.target === ctx.script && event.event === 'sensor') event.payload['detected'] = []
  }
  const stack = ctx.state.detectedStack
  const current = stack.at(-1)
  if (current?.event === 'sensor') stack[stack.length - 1] = { ...current, entries: [] }
}
