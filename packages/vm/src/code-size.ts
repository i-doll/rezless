import type { Script as Ast, BinaryExpression, BinaryOp, Expression, Param, Statement, TypeName } from '@rezless/parser'
import { CONSTANT_TABLE } from './generated/constants_table.js'
import { BUILTIN_SPECS } from './generated/functions.js'
import type { BuiltinSpec } from './generated/functions.js'
import { own } from './own.js'
import type { FunctionSignature } from './script.js'
import { binaryType } from './typecheck.js'

/** The functions outside the LSL definitions that a script may call. */
type DeclaredFunctions = Readonly<Record<string, FunctionSignature>>

/**
 * The memory a script's code takes: its assembly, in whole 512-byte blocks. Copies of a script share its tree and its
 * declared functions.
 */
export function codeBytes(ast: Ast, functions?: DeclaredFunctions): number {
  const known = sizes.get(ast)
  if (known && known.functions === functions) return known.bytes
  const bytes = Math.ceil(assemblyBytes(ast, functions) / BLOCK) * BLOCK
  sizes.set(ast, { functions, bytes })
  return bytes
}

const sizes = new WeakMap<Ast, { readonly functions: DeclaredFunctions | undefined; readonly bytes: number }>()

/**
 * The size of the .NET assembly a script compiles to.
 *
 * It follows from the source. Linden Lab's compiler turns each construct into fixed instructions, the ones
 * secondlife/tailslide writes (MIT). Second Life then rewrites every function that can pause, which is one with a
 * library call, a call of one of the script's own functions or a jump back, so that it can keep the function's
 * variables and stack in a frame and go on later. What the rewriting costs was worked out from llGetUsedMemory
 * readings in Second Life (main grid, LSL Mono, 2026-12-14): the numbers below are the ones that give every reading.
 * code-size.test.ts has the readings that prove them.
 */
export function assemblyBytes(ast: Ast, functions: DeclaredFunctions = {}): number {
  return new Compiler(ast, functions).fileSize()
}

const BLOCK = 512

/** What every script's file holds: its code and headers, and where its tables and heaps stand (modulo 4). */
const FIXED = { code: 2144, rows: 2, names: 0, texts: 1, signatures: 0 }

/** Names every script's file holds. A global or a parameter with one of them takes no room for its name. */
const NAMES = ['mscorlib', 'LslLibrary', 'UThread', 'IsSaveDue', 'IsRestoring', 'Pop']

/** Sizes of table rows, in bytes. */
const ROW = { type: 6, assembly: 20, member: 6, field: 6, method: 14, param: 6, locals: 2 }

/** A function that can pause gets a class for its frames: these rows, "Frame" after its name, and this much code. */
const FRAME = { rows: 58, suffix: 'Frame', code: 192, perVariable: 16 }

type Ty = TypeName | 'void'

/** A type as .NET has it: a float on the stack is a single or a double, a comparison of strings gives a bool. */
type NetType = Ty | 'double' | 'bool' | 'object' | 'script' | `frame ${number}`

/** An expression's LSL type, and what it leaves on the stack. */
interface Value {
  readonly type: Ty
  readonly net: NetType
}

const INTEGER: Value = { type: 'integer', net: 'integer' }

/** A variable; `index` is a local's place. */
interface Variable {
  readonly where: 'global' | 'param' | 'local'
  readonly type: TypeName
  readonly index: number
}

/** Something on the stack: a value, or the address a member of a vector or rotation is stored through. */
type Item = NetType | `address of a ${Variable['where']}`

/** A place where a function can pause: after a library call, a call of the script's own, or a jump back. */
interface Pause {
  readonly own: boolean
  /** What the call gives back. */
  readonly result: NetType
  /** What is kept, from the top down: a library call's result, and the stack under the call. */
  readonly items: ReadonlyArray<Item>
}

interface Method {
  readonly name: string
  readonly returns: Ty
  readonly params: ReadonlyArray<TypeName>
  readonly locals: TypeName[]
  readonly pauses: Pause[]
  readonly stack: Item[]
  readonly scopes: Array<Map<string, Variable>>
  /** The jumps since the last label of each name. */
  readonly jumps: Map<string, number>
  /** Bytes of instructions, as the compiler writes them. */
  code: number
}

/** .NET types whose values are held in place; a string or a list is an object. */
const VALUE_TYPES: ReadonlySet<NetType> = new Set(['integer', 'float', 'key', 'vector', 'rotation'])

/** Types written as one byte in a signature. The others are classes. */
const PLAIN: ReadonlySet<NetType> = new Set(['void', 'integer', 'float', 'double', 'bool', 'string', 'object'])

const CONSTRUCTOR = '.ctor'

const SECOND_LIFE = 'LindenLab.SecondLife'

/** [assembly, namespace, name] of the classes a script refers to. */
const CLASSES = {
  key: ['ScriptTypes', SECOND_LIFE, 'Key'],
  vector: ['ScriptTypes', SECOND_LIFE, 'Vector'],
  rotation: ['ScriptTypes', SECOND_LIFE, 'Quaternion'],
  list: ['mscorlib', 'System.Collections', 'ArrayList'],
  string: ['mscorlib', 'System', 'String'],
  integer: ['mscorlib', 'System', 'Int32'],
  float: ['mscorlib', 'System', 'Single'],
  Convert: ['mscorlib', 'System', 'Convert'],
  Library: ['LslLibrary', SECOND_LIFE, 'Library'],
  LslRunTime: ['LslLibrary', SECOND_LIFE, 'LslRunTime'],
  LslUserScript: ['LslUserScript', SECOND_LIFE, 'LslUserScript'],
} as const
type ClassName = keyof typeof CLASSES

/** Event handlers whose method has another name than the event. linkset_data's is three letters shorter; which is unknown. */
const HANDLER_NAMES: Readonly<Record<string, string>> = {
  listen: 'chat',
  on_rez: 'rez',
  run_time_permissions: 'run_time_perms',
  remote_data: 'remote_event',
  linkset_data: 'link_data',
}

/** Bytes of the instructions that push a type's default value. */
const DEFAULT_CODE: Readonly<Record<Ty, number>> = {
  void: 0, integer: 1, float: 9, string: 5, key: 10, vector: 32, rotation: 41, list: 5,
}

const OPERATORS: Partial<Record<BinaryOp, string>> = {
  '-': 'Subtract', '*': 'Multiply', '/': 'Divide', '%': 'Modulo', '<<': 'ShiftLeft', '>>': 'ShiftRight',
}

const pad4 = (n: number): number => Math.ceil(n / 4) * 4
/**
 * Bytes to load or store a local: the first four have instructions of their own. In-world the place of the 257th is the
 * first one's again, which rezless doesn't copy: there the two are one variable.
 */
const local = (index: number): number => (index % 256 < 4 ? 1 : 2)
/** Bytes to read, set or point at a parameter. */
const PARAM = 5
/** Bytes of the length before an entry of a heap. */
const lengthPrefix = (n: number): number => (n < 0x80 ? 1 : n < 0x4000 ? 2 : 4)
/** A class is written as its place in the file's table of types, times four: two bytes for the 32nd on, the 30th frame. */
const sizeInSignature = (t: NetType): number =>
  PLAIN.has(t) ? 1 : t.startsWith('frame ') && Number(t.slice(6)) >= 30 ? 3 : 2
/** A small method's header is 1 byte, any other's 12. */
const methodSize = (code: number): number => pad4((code < (code % 2 ? 32 : 64) ? 1 : 12) + code)
const bytesOf = (strings: Iterable<string>): number => {
  let n = 0
  for (const s of strings) n += new TextEncoder().encode(s).length + 1
  return n
}

class Compiler {
  // The file's heaps hold each entry once.
  private readonly names = new Set<string>(NAMES)
  private readonly frameNames: string[] = []
  private readonly texts = new Set<string>()
  private readonly signatures = new Map<string, number>()
  private readonly members = new Set<string>()
  private readonly classes = new Set<ClassName>()
  private readonly assemblies = new Set<string>(['mscorlib', 'LslLibrary', 'LslUserScript'])
  private readonly localLists = new Set<string>()
  private rows = 0
  private code = 0
  /** The most variables any frame keeps. They are named by their place. */
  private kept = 0
  private callsOwnVoid = false
  private callsOwnValue = false
  private returnsWhenPaused = false

  private readonly globals = new Map<string, Variable>()
  private readonly functions: ReadonlyMap<string, { readonly returns: Ty; readonly params: ReadonlyArray<TypeName> }>
  private method: Method = newMethod('', [], 'void')

  constructor(
    private readonly ast: Ast,
    private readonly declared: DeclaredFunctions,
  ) {
    this.functions = new Map(
      ast.functions.map((f) => [f.name, { returns: f.returnType ?? 'void', params: f.params.map((p) => p.typeName) }]),
    )
  }

  fileSize(): number {
    this.constructorMethod()
    for (const f of this.ast.functions) this.function(`g${f.name}`, f.params, f.returnType ?? 'void', f.body)
    for (const s of this.ast.states) {
      for (const h of s.handlers) this.function(`e${s.name}${own(HANDLER_NAMES, h.name) ?? h.name}`, h.params, 'void', h.body)
    }

    // What Second Life's own code in the script refers to. A call of one of the script's functions brings these two names
    // and 8 bytes more, a signature, and a row for calls that give nothing and another for calls that give a value.
    // Handing over a value brings one more name and signature.
    let { rows, names, signatures } = FIXED
    if (this.callsOwnVoid) rows += ROW.member
    if (this.callsOwnValue) rows += ROW.member
    if (this.callsOwnVoid || this.callsOwnValue) {
      this.names.add('IsSaving').add('Peek')
      names += 8
      signatures += 4
    }
    if (this.callsOwnValue || this.returnsWhenPaused) {
      this.names.add('Resume')
      signatures += 4
    }
    for (let i = 1; i <= this.kept; i++) names += 3 + String(i).length
    rows += this.rows + ROW.member * this.members.size + ROW.type * this.classes.size
    rows += ROW.assembly * (this.assemblies.size - 3)
    rows += ROW.locals * this.localLists.size
    names += bytesOf(this.names) + bytesOf(this.frameNames)
    for (const size of this.signatures.values()) signatures += size
    // A reference to ScriptTypes carries its 8-byte key token.
    if (this.assemblies.has('ScriptTypes')) signatures += 9
    let texts = FIXED.texts
    for (const s of this.texts) texts += lengthPrefix(2 * s.length + 1) + 2 * s.length + 1
    return FIXED.code + this.code + pad4(rows) + pad4(names) + pad4(texts) + pad4(signatures)
  }

  // ---- What the file holds once ----

  private class(name: ClassName): void {
    if (this.classes.has(name)) return
    this.classes.add(name)
    const [assembly, namespace, className] = CLASSES[name]
    this.names.add(namespace).add(className)
    if (!this.assemblies.has(assembly)) {
      this.assemblies.add(assembly)
      this.names.add(assembly)
    }
  }

  private signature(kind: 'static' | 'instance' | 'field' | 'locals', types: ReadonlyArray<NetType>): string {
    const key = `${kind}:${types.join()}`
    if (!this.signatures.has(key)) {
      const count = kind === 'field' ? 0 : lengthPrefix(kind === 'locals' ? types.length : types.length - 1)
      const size = types.reduce((n, t) => n + sizeInSignature(t), 1 + count)
      this.signatures.set(key, lengthPrefix(size) + size)
      for (const t of types) if (t === 'key' || t === 'vector' || t === 'rotation' || t === 'list') this.class(t)
    }
    return key
  }

  private member(owner: ClassName, name: string, kind: 'static' | 'instance' | 'field', types: ReadonlyArray<NetType>): void {
    this.class(owner)
    this.names.add(name)
    this.members.add(`${owner}.${name} ${this.signature(kind, types)}`)
  }

  // ---- Methods ----

  /** The script's constructor sets its globals. */
  private constructorMethod(): void {
    const m = this.begin(CONSTRUCTOR, [], 'void')
    for (const g of this.ast.globals) {
      m.code += 1 + 5
      if (g.init) this.convert(this.initialValue(g.init), g.typeName)
      else this.defaultValue(g.typeName)
      this.globals.set(g.name, { where: 'global', type: g.typeName, index: 0 })
      this.names.add(g.name)
      this.signature('field', [g.typeName])
    }
    m.code += 1 + 5 + 1
    this.rows += ROW.field * this.ast.globals.length
    this.code += methodSize(m.code)
  }

  private begin(name: string, params: ReadonlyArray<Param>, returns: Ty): Method {
    this.names.add(name)
    for (const p of params) this.names.add(p.name)
    const m = newMethod(name, params, returns)
    this.signature('instance', [returns, ...m.params])
    this.rows += ROW.method + ROW.param * params.length
    this.method = m
    return m
  }

  private function(name: string, params: ReadonlyArray<Param>, returns: Ty, body: Statement): void {
    const m = this.begin(name, params, returns)
    if (!this.statement(body)) m.code += 1
    // With no closing return, a jump over an `else` that ends the function counts as a jump back.
    else for (let s: Statement | undefined = body; s; ) {
      if (s.kind === 'BlockStatement') s = s.body.at(-1)
      else if (s.kind === 'IfStatement' && s.alternate) {
        this.pause(false, 'void')
        s = s.alternate
      } else break
    }
    // A jump goes to the last label of its name, so those counted since then jump back.
    for (const jumps of m.jumps.values()) for (let i = 0; i < jumps; i++) this.pause(false, 'void')
    if (m.pauses.length > 0) return this.pausing(m)
    // Every function gets one more local, whether it can pause or not.
    this.localLists.add(this.signature('locals', [...m.locals, 'integer']))
    this.code += pad4(12 + m.code)
  }

  /** A function that can pause: the code to save and restore it, and the class of its frames. */
  private pausing(m: Method): void {
    // One hidden local for each value kept from the stack, shared between pauses by type.
    const slots: NetType[] = []
    const placesOf = new Map<string, number>()
    const places = m.pauses.map((p) => {
      const count = new Map<NetType, number>()
      return p.items.map((item) => {
        if (item === 'address of a local' || item === 'address of a param') return null
        const type = item === 'address of a global' ? 'script' : item
        const n = (count.get(type) ?? 0) + 1
        count.set(type, n)
        const key = `${type} ${n}`
        if (!placesOf.has(key)) {
          // After the script's own locals comes the place to go on from, then these.
          placesOf.set(key, m.locals.length + 1 + slots.length)
          slots.push(type)
        }
        return placesOf.get(key)!
      })
    })
    const { params, locals, returns } = m
    const variables = locals.length + slots.length
    const resume = locals.length
    const frame = variables + 1

    let code = m.code + 3 + 10 * params.length + 4 * (local(resume) - 1) + 3 * (local(frame) - 1)
    for (let i = 0; i <= variables; i++) if (i !== resume) code += 5 + 2 * local(i) + local(frame)
    m.pauses.forEach((p, n) => {
      code += 24 + local(resume)
      if (p.own) code += p.result === 'void' ? 15 : VALUE_TYPES.has(p.result) ? 26 : 21
      else if (p.items.length > 0) code += 5
      p.items.forEach((item, i) => {
        if (item === 'address of a local') code += 3
        else if (item === 'address of a param') code += 7
        else if (item === 'address of a global') code += 6 + 3 * local(places[n]![i]!)
        else code += 2 * local(places[n]![i]!)
      })
    })
    if (returns !== 'void') code += local(frame + 1)
    this.code += pad4(12 + code)

    const all = params.length + variables
    const boxed = VALUE_TYPES.has(returns)
    this.code += FRAME.code + pad4((all === 0 || all === 2 ? 1 : 12) + 7 * all) - 4
    this.code += pad4((params.length > (boxed ? 2 : 6) ? 12 : 1) + 2 * params.length + (boxed ? 5 : 0)) - 4
    this.rows += FRAME.rows + FRAME.perVariable * all + ROW.locals
    const number = this.frameNames.push(m.name + FRAME.suffix)
    this.kept = Math.max(this.kept, variables)
    this.signature('locals', [...locals, ...slots, 'integer', `frame ${number}`, ...(returns === 'void' ? [] : [returns])])
    this.signature('instance', ['void', 'script', 'integer', ...params, ...locals, 'integer', ...slots])
    for (const t of ['script', ...params, ...locals, ...slots] as const) this.signature('field', [t])
    if (returns !== 'void') this.returnsWhenPaused = true
    if (returns === 'integer' || returns === 'float') this.class(returns)
  }

  /** The function can pause here, with what is on the stack and a library call's `result` to keep. */
  private pause(own: boolean, result: NetType, extra: ReadonlyArray<Item> = []): void {
    const items = [...this.method.stack, ...extra]
    if (!own && result !== 'void') items.push(result)
    this.method.pauses.push({ own, result, items: items.reverse() })
  }

  // ---- Statements ----

  /** Returns whether the statement ends in a return, so that the function needs no closing one. */
  private statement(s: Statement): boolean {
    const m = this.method
    switch (s.kind) {
      case 'BlockStatement': {
        m.scopes.push(new Map())
        let returned = false
        for (const b of s.body) returned = this.statement(b)
        m.scopes.pop()
        return returned
      }
      case 'EmptyStatement':
        return false
      case 'VariableDeclaration': {
        if (s.init) this.convert(this.expression(s.init), s.typeName)
        else this.defaultValue(s.typeName)
        const index = m.locals.push(s.typeName) - 1
        m.scopes.at(-1)!.set(s.name, { where: 'local', type: s.typeName, index })
        m.code += local(index)
        return false
      }
      case 'ExpressionStatement':
        this.unused(s.expression)
        return false
      case 'ReturnStatement':
        if (s.argument) this.convert(this.expression(s.argument), m.returns)
        m.code += 1
        return true
      case 'IfStatement': {
        this.condition(s.test)
        m.code += 5
        const then = this.statement(s.consequent)
        if (!s.alternate) return false
        m.code += 5
        return this.statement(s.alternate) && then
      }
      case 'WhileStatement':
        this.condition(s.test)
        m.code += 5
        this.statement(s.body)
        m.code += 5
        this.pause(false, 'void')
        return false
      case 'DoWhileStatement': {
        this.statement(s.body)
        const test = this.condition(s.test)
        m.code += 5
        this.pause(false, 'void', [test])
        return false
      }
      case 'ForStatement':
        for (const e of s.init) this.unused(e)
        if (s.test) this.condition(s.test)
        m.code += 5
        this.statement(s.body)
        for (const e of s.update) this.unused(e)
        m.code += 5
        this.pause(false, 'void')
        return false
      case 'JumpStatement':
        m.code += 5
        if (m.jumps.has(s.label)) m.jumps.set(s.label, m.jumps.get(s.label)! + 1)
        return false
      case 'LabelStatement':
        m.jumps.set(s.name, 0)
        return false
      case 'StateChangeStatement':
        this.texts.add(s.target)
        m.code += 1 + 5 + 5 + 1
        this.member('LslUserScript', 'ChangeState', 'instance', ['void', 'string'])
        // For `if (x) state y;` in a function that gives a value.
        if (m.returns !== 'void') this.defaultValue(m.returns)
        return false
    }
  }

  /** An expression whose value is dropped. */
  private unused(e: Expression): void {
    if (this.expression(e).net !== 'void') this.method.code += 1
  }

  /** A test; returns what it leaves on the stack to branch on. */
  private condition(e: Expression): NetType {
    const v = this.expression(e)
    switch (v.type) {
      case 'integer':
        return v.net
      case 'key':
        this.call('LslUserScript', 'IsNonNullUuid', 'bool', ['key'])
        return 'bool'
      case 'float':
        this.method.code += 9 + 2 + 3
        break
      case 'string':
        this.defaultValue('string')
        this.call('string', 'op_Equality', 'bool', ['string', 'string'])
        this.method.code += 3
        break
      default:
        this.defaultValue(v.type)
        this.call('LslUserScript', 'Equals', 'integer', [v.type, v.type])
        this.method.code += 3
    }
    return 'integer'
  }

  // ---- Expressions ----

  private call(owner: ClassName, name: string, returns: NetType, params: ReadonlyArray<NetType>): void {
    this.member(owner, name, 'static', [returns, ...params])
    this.method.code += 5
  }

  /** Run `body` with `items` on the stack beneath it. */
  private above<T>(items: ReadonlyArray<Item>, body: () => T): T {
    this.method.stack.push(...items)
    const result = body()
    this.method.stack.length -= items.length
    return result
  }

  /** Evaluate each argument with the ones before it on the stack. */
  private pushAll(args: ReadonlyArray<Expression>, beneath: ReadonlyArray<Item>, one: (e: Expression, i: number) => NetType): void {
    const { stack } = this.method
    const base = stack.length
    stack.push(...beneath)
    args.forEach((e, i) => stack.push(one(e, i)))
    stack.length = base
  }

  private defaultValue(type: Ty): void {
    if (type === 'string' || type === 'key') this.texts.add('')
    if (type === 'key') this.member('LslUserScript', 'CreateKey', 'static', ['key', 'string'])
    if (type === 'vector') this.member('LslUserScript', 'CreateVector', 'static', ['vector', 'float', 'float', 'float'])
    if (type === 'rotation') this.member('LslUserScript', 'CreateQuaternion', 'static', ['rotation', 'float', 'float', 'float', 'float'])
    if (type === 'list') this.member('LslUserScript', 'CreateList', 'static', ['list'])
    this.method.code += DEFAULT_CODE[type]
  }

  private text(s: string): Value {
    this.texts.add(s)
    this.method.code += 5
    return { type: 'string', net: 'string' }
  }

  /** Turn the value on the stack into `to` where LSL does so by itself; returns what is there then. */
  private convert(v: Value, to: Ty): NetType {
    if (v.type === 'integer' && to === 'float') {
      this.method.code += 1
      return 'double'
    }
    if (to === 'key' || to === 'string') this.cast(v.type, to)
    return v.type === to ? v.net : to
  }

  private cast(from: Ty, to: Ty): void {
    if (from === to) return
    switch (to) {
      case 'list':
        this.box(from)
        return this.call('LslUserScript', 'CreateList', 'list', ['object'])
      case 'float':
        if (from === 'string') this.call('LslRunTime', 'StringToFloat', 'float', ['string'])
        else this.method.code += 1
        return
      case 'integer':
        return this.call('LslRunTime', from === 'float' ? 'ToInteger' : 'StringToInt', 'integer', [from])
      case 'string':
        if (from === 'list') return this.call('LslRunTime', 'ListToString', 'string', ['list'])
        return this.call(from === 'integer' ? 'Convert' : from === 'float' ? 'LslRunTime' : 'LslUserScript', 'ToString', 'string', [from])
      case 'key':
        return this.call('LslUserScript', 'CreateKey', 'key', ['string'])
      case 'vector':
        return this.call('LslUserScript', 'ParseVector', 'vector', ['string'])
      case 'rotation':
        return this.call('LslUserScript', 'ParseQuaternion', 'rotation', ['string'])
    }
  }

  /** Make an object of the value on the stack, as a list holds it. */
  private box(type: Ty): NetType {
    if (!VALUE_TYPES.has(type)) return type
    this.class(type as TypeName)
    this.method.code += 5
    return 'object'
  }

  private find(name: string): Variable | undefined {
    const { scopes } = this.method
    for (let i = scopes.length - 1; i >= 0; i--) {
      const v = scopes[i]!.get(name)
      if (v) return v
    }
    return this.globals.get(name)
  }

  private variableOf(e: Expression): { readonly v: Variable; readonly component: string | null } {
    const component = e.kind === 'MemberExpression' ? e.property : null
    const object = e.kind === 'MemberExpression' ? e.object : e
    const v = object.kind === 'Identifier' ? this.find(object.name) : undefined
    return { v: v ?? { where: 'local', type: 'integer', index: 0 }, component }
  }

  /** Push what a store needs beneath the value: the script for a global, the address of a vector or rotation. */
  private container(e: Expression): void {
    const { v, component } = this.variableOf(e)
    if (v.where === 'global') this.method.code += 1
    if (component) this.method.code += v.where === 'local' ? 2 : 5
  }

  private load(e: Expression): Value {
    const { v, component } = this.variableOf(e)
    this.container(e)
    if (component) {
      this.member(v.type, component, 'field', ['float'])
      this.method.code += 5
      return { type: 'float', net: 'float' }
    }
    this.method.code += v.where === 'local' ? local(v.index) : 5
    return { type: v.type, net: v.type }
  }

  /** Store the value on the stack and leave it there; returns what is left. */
  private store(e: Expression, net: NetType): NetType {
    const { v, component } = this.variableOf(e)
    if (!component && v.where !== 'global') {
      this.method.code += 1 + (v.where === 'local' ? local(v.index) : PARAM)
      return net
    }
    this.method.code += 5
    return this.load(e).net
  }

  /** A global's starting value. Its list is filled from the front, where an expression's is filled from the back. */
  private initialValue(e: Expression): Value {
    if (e.kind !== 'ListLiteral') return this.expression(e)
    this.call('LslUserScript', 'CreateList', 'list', [])
    for (const el of e.elements) {
      this.box(this.expression(el).type)
      this.call('LslUserScript', 'Append', 'list', ['list', 'object'])
    }
    return { type: 'list', net: 'list' }
  }

  private expression(e: Expression): Value {
    const m = this.method
    switch (e.kind) {
      case 'IntegerLiteral':
        m.code += 5
        return INTEGER
      case 'FloatLiteral':
        m.code += 9
        return { type: 'float', net: 'double' }
      case 'StringLiteral':
        return this.text(e.value)
      case 'VectorLiteral':
        this.pushAll([e.x, e.y, e.z], [], (c) => this.convert(this.expression(c), 'float'))
        this.call('LslUserScript', 'CreateVector', 'vector', ['float', 'float', 'float'])
        return { type: 'vector', net: 'vector' }
      case 'RotationLiteral':
        this.pushAll([e.x, e.y, e.z, e.s], [], (c) => this.convert(this.expression(c), 'float'))
        this.call('LslUserScript', 'CreateQuaternion', 'rotation', ['float', 'float', 'float', 'float'])
        return { type: 'rotation', net: 'rotation' }
      case 'ListLiteral':
        this.pushAll(e.elements, [], (el) => this.box(this.expression(el).type))
        this.call('LslUserScript', 'CreateList', 'list', [])
        for (const _ of e.elements) this.call('LslUserScript', 'Prepend', 'list', ['object', 'list'])
        return { type: 'list', net: 'list' }
      case 'Identifier':
        return this.find(e.name) ? this.load(e) : this.constant(e.name)
      case 'MemberExpression':
        return this.load(e)
      case 'CastExpression': {
        const v = this.expression(e.argument)
        this.cast(v.type, e.targetType)
        if (v.type === e.targetType) return v
        return { type: e.targetType, net: v.type === 'integer' && e.targetType === 'float' ? 'double' : e.targetType }
      }
      case 'PrintExpression': {
        const v = this.expression(e.argument)
        this.cast(v.type, 'string')
        this.call('Library', 'Print', 'void', ['string'])
        this.pause(false, 'void')
        return { type: v.type, net: 'void' }
      }
      case 'CallExpression':
        return this.callExpression(e.callee, e.args)
      case 'UnaryExpression': {
        const v = this.expression(e.argument)
        if (e.operator === '!') return this.not()
        if (e.operator === '~') {
          m.code += 1
          return INTEGER
        }
        if (v.type === 'vector' || v.type === 'rotation') {
          this.call('LslUserScript', 'Negate', v.type, [v.type])
          return { type: v.type, net: v.type }
        }
        // A global's starting value has its negative numbers as constants.
        if (m.name !== CONSTRUCTOR) m.code += 1
        return v
      }
      case 'UpdateExpression': {
        const { v, component } = this.variableOf(e.argument)
        const type = component ? 'float' : v.type
        if (!e.prefix) this.load(e.argument)
        this.container(e.argument)
        this.load(e.argument)
        m.code += (type === 'float' ? 9 : 1) + 1
        const net = this.store(e.argument, type === 'float' ? 'double' : type)
        if (e.prefix) return { type, net }
        m.code += 1
        return { type, net: type }
      }
      case 'AssignmentExpression': {
        const { v, component } = this.variableOf(e.target)
        const type = component ? 'float' : v.type
        this.container(e.target)
        const beneath: Item[] =
          component ? [`address of a ${v.where}`] : v.where === 'global' ? ['script'] : []
        const net = this.above(beneath, () => {
          if (e.operator === '=') return this.convert(this.expression(e.value), type)
          const op = e.operator.slice(0, -1) as BinaryOp
          if (op === '*' && type === 'integer' && !isPrint(e.value)) return this.multiplyInteger(e.target, e.value)
          return this.convert(this.binary([{ operator: op, left: e.target, right: e.value }]), type)
        })
        return { type: this.typeOf(e), net: this.store(e.target, net) }
      }
      case 'BinaryExpression':
        return this.binary(rowOf(e))
    }
  }

  /** `integer *= value`: a float is multiplied as one and turned back. */
  private multiplyInteger(target: Expression, value: Expression): NetType {
    const v = this.expression(value)
    this.above([v.net], () => this.load(target))
    this.method.code += 1
    if (v.type === 'float') {
      this.method.code += 1
      this.cast('float', 'integer')
    }
    return 'integer'
  }

  private constant(name: string): Value {
    const spec = own(CONSTANT_TABLE, name)
    const type = (spec?.type ?? 'integer') as TypeName
    switch (type) {
      case 'string':
      case 'key':
        return this.text(String(spec!.value))
      case 'vector':
        this.method.code += 3 * 9
        this.call('LslUserScript', 'CreateVector', 'vector', ['float', 'float', 'float'])
        return { type, net: type }
      case 'rotation':
        this.method.code += 4 * 9
        this.call('LslUserScript', 'CreateQuaternion', 'rotation', ['float', 'float', 'float', 'float'])
        return { type, net: type }
      case 'float':
        this.method.code += 9
        return { type, net: 'double' }
      default:
        this.method.code += 5
        return { type, net: type }
    }
  }

  private callExpression(name: string, args: ReadonlyArray<Expression>): Value {
    const mine = this.functions.get(name)
    const { params, returns } = mine ?? this.libraryFunction(name)
    if (mine) this.method.code += 1
    this.pushAll(args, mine ? ['script'] : [], (a, i) => {
      const v = this.expression(a)
      return this.convert(v, params[i] ?? v.type)
    })
    if (mine) {
      this.method.code += 5
      if (returns === 'void') this.callsOwnVoid = true
      else this.callsOwnValue = true
      // The result comes back as an object.
      if (returns === 'integer' || returns === 'float' || returns === 'string') this.class(returns)
    } else this.call('Library', name, returns, params)
    this.pause(mine !== undefined, returns)
    return { type: returns, net: returns }
  }

  /** A library function's types. One that the test declares counts like Second Life's own. */
  private libraryFunction(name: string): { readonly returns: Ty; readonly params: ReadonlyArray<Ty> } {
    const spec = own(BUILTIN_SPECS as Record<string, BuiltinSpec>, name)
    if (spec) return { returns: spec.returnType as Ty, params: spec.params.map((p) => p.type as Ty) }
    const declared = own(this.declared, name)
    return { returns: declared?.returns ?? 'void', params: declared?.params ?? [] }
  }

  /**
   * Operators in a row, outermost first: `a - b + c` is `+ c`, then `- b`, with `a` at the end. Each one's right
   * operand is evaluated before its left, so the last comes first. A row can be thousands long, so no recursion.
   */
  private binary(row: ReadonlyArray<Operation>): Value {
    const { stack } = this.method
    const first = row.at(-1)!.left
    const leftTypes: Ty[] = []
    let type = this.typeOf(first)
    for (let i = row.length - 1; i >= 0; i--) {
      leftTypes[i] = type
      type = resultType(row[i]!.operator, type, this.typeOf(row[i]!.right))
    }
    // In-world (main grid, Mono, 2026-12-14) an operator beside a print is left out, and the other side's value stays. Only
    // the turning around of != is there.
    const beside = row.map(({ right }, i) => isPrint(right) || (i === row.length - 1 && isPrint(first)))
    const rights = row.map(({ operator, right }, i) => {
      let value = this.expression(right)
      if (operator === '&&') {
        this.method.code += 3
        value = INTEGER
      } else if (!beside[i]) value = this.operand(value, leftTypes[i]!)
      if (value.net !== 'void') stack.push(value.net)
      return value
    })
    let left = this.expression(first)
    for (let i = row.length - 1; i >= 0; i--) {
      const { operator } = row[i]!
      const right = rights[i]!
      if (right.net !== 'void') stack.pop()
      if (beside[i]) {
        left = { type: leftTypes[i - 1] ?? type, net: isPrint(row[i]!.right) ? left.net : right.net }
        if (operator === '!=') left = this.not()
      } else left = this.operate(operator, this.operand(left, right.type), right)
    }
    return left
  }

  /** An integer beside a float or a vector is made a float. */
  private operand(v: Value, other: Ty): Value {
    if (v.type !== 'integer' || (other !== 'float' && other !== 'vector')) return v
    this.method.code += 1
    return { type: 'float', net: 'double' }
  }

  /** `l op r`, with both on the stack. */
  private operate(op: BinaryOp, l: Value, r: Value): Value {
    const m = this.method
    const numeric = (l.type === 'integer' || l.type === 'float') && (r.type === 'integer' || r.type === 'float')
    switch (op) {
      case '&&': case '||':
        m.code += 7
        return INTEGER
      case '+':
        if (r.type === 'list' && l.type !== 'list') {
          this.box(l.type)
          this.call('LslUserScript', 'Prepend', 'list', ['list', 'object'])
          return { type: 'list', net: 'list' }
        }
        if (numeric) {
          m.code += 1
          return l
        }
        this.call('LslUserScript', l.type === 'list' ? 'Append' : 'Add', l.type, [r.type, l.type])
        return { type: l.type, net: l.type }
      case '==':
      case '!=': {
        let net: NetType = 'integer'
        if (numeric) m.code += 2
        else if (r.type === 'string') {
          this.cast(l.type, 'string')
          this.call('string', 'op_Equality', 'bool', ['string', 'string'])
          net = 'bool'
        } else if (r.type === 'list' && op === '!=') {
          this.call('LslUserScript', 'NotEquals', 'integer', ['list', 'list'])
          return INTEGER
        } else {
          if (r.type === 'key') this.cast(l.type, 'key')
          this.call('LslUserScript', 'Equals', 'integer', [r.type, r.type])
        }
        return op === '==' ? { type: 'integer', net } : this.not()
      }
      case '<': case '>':
        m.code += 2
        return INTEGER
      case '<=': case '>=':
        m.code += 5
        return INTEGER
      case '&': case '|': case '^':
        m.code += 1
        return INTEGER
    }
    if (op === '*' && numeric) {
      m.code += 1
      return l
    }
    const type = resultType(op, l.type, r.type)
    const net = type === 'float' && numeric ? 'double' : type
    const params = numeric && type === 'float' ? (['double', 'double'] as const) : [r.type, l.type]
    this.call('LslUserScript', OPERATORS[op]!, net, params)
    return { type, net }
  }

  /** Turn the truth of what is on the stack around. */
  private not(): Value {
    this.method.code += 3
    return INTEGER
  }

  /** The type of an expression, without adding its code. */
  private typeOf(e: Expression): Ty {
    switch (e.kind) {
      case 'IntegerLiteral': return 'integer'
      case 'FloatLiteral': case 'MemberExpression': return 'float'
      case 'StringLiteral': return 'string'
      case 'VectorLiteral': return 'vector'
      case 'RotationLiteral': return 'rotation'
      case 'ListLiteral': return 'list'
      case 'Identifier': return this.find(e.name)?.type ?? ((own(CONSTANT_TABLE, e.name)?.type ?? 'integer') as Ty)
      case 'CallExpression': return (this.functions.get(e.callee) ?? this.libraryFunction(e.callee)).returns
      case 'CastExpression': return e.targetType
      case 'UnaryExpression': case 'UpdateExpression': case 'PrintExpression': return this.typeOf(e.argument)
      case 'AssignmentExpression': {
        const type = this.typeOf(e.target)
        // `integer *= float` leaves an integer, which Second Life takes for a float.
        return type === 'integer' && e.operator === '*=' ? this.typeOf(e.value) : type
      }
      case 'BinaryExpression': {
        const row = rowOf(e).reverse()
        return row.reduce((type, b) => resultType(b.operator, type, this.typeOf(b.right)), this.typeOf(row[0]!.left))
      }
    }
  }
}

const isPrint = (e: Expression): boolean => e.kind === 'PrintExpression'

/** An operator and its two sides. */
type Operation = Pick<BinaryExpression, 'operator' | 'left' | 'right'>

/** The operators of `a op b op c`, outermost first: the tree leans left. */
function rowOf(e: BinaryExpression): Operation[] {
  const row: Operation[] = []
  for (let at: Expression = e; at.kind === 'BinaryExpression'; at = at.left) row.push(at)
  return row
}

/** The type of `l op r`, in a script that has passed the type check. */
const resultType = (op: BinaryOp, l: Ty, r: Ty): Ty => (binaryType(op, l, r) ?? 'integer') as Ty

function newMethod(name: string, params: ReadonlyArray<Param>, returns: Ty): Method {
  return {
    name,
    returns,
    params: params.map((p) => p.typeName),
    locals: [],
    pauses: [],
    stack: [],
    scopes: [new Map(params.map((p) => [p.name, { where: 'param', type: p.typeName, index: 0 } as const]))],
    jumps: new Map(),
    code: 0,
  }
}
