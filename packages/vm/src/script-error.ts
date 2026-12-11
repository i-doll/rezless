import { RuntimeError } from './memory.js'

/**
 * An error a mock throws to raise an error in the script at the call: a Lua
 * error that `pcall` can catch in SLua, a run-time error that crashes an LSL
 * script. Any other exception from a mock reaches the test.
 */
export class ScriptError extends RuntimeError {
  constructor(message: string) {
    super(message)
    this.name = 'ScriptError'
  }
}
