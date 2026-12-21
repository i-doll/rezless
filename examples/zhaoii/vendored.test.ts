import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const vendorDir = new URL('./zhaoii/', import.meta.url)

const hashes: Record<string, string> = {
  'buttonGsit/Button Handler.lsl': '59b8da0e85aafe17e7c10ab4af47d2c8ce4f271eb2074654d8f32e2e8e9db570',
  'buttonGsit/layout': 'd37f3d77b1a838a01a1d505a51fe1707a3920121872b8de6857b148aabf52251',
  'Button Handler OnOff.lsl': '8d772ed86e683b115c3908988f0ddc474afed43770aa6942ffaee9a09343a270',
  'buttonLoad/Button Handler.lsl': '59b8da0e85aafe17e7c10ab4af47d2c8ce4f271eb2074654d8f32e2e8e9db570',
  'buttonLoad/layout': '5ceadcd5f43f2ffdfb1e9f054c19e485874b68ee5ba672860aae86651cc4b160',
  'buttonMenuHide/Button Handler MenuHide.lsl': '04c62f0b0daed6602df04c2caa20076971e253a3510600c195b7c89e2f2cbd7a',
  'buttonMenuHide/layout': 'ac5e45c9c6f0c3e874e49d36374f03cc06d78ef9f730787f67049678b371e634',
  'buttonNextStand/Button Handler.lsl': '59b8da0e85aafe17e7c10ab4af47d2c8ce4f271eb2074654d8f32e2e8e9db570',
  'buttonNextStand/layout': 'f78c9267686a7c605b4d1b1b982db9005c514d61d7bf8a258a83f015fbe0fa4b',
  'buttonSit/Button Handler.lsl': '59b8da0e85aafe17e7c10ab4af47d2c8ce4f271eb2074654d8f32e2e8e9db570',
  'buttonSit/layout': '8e825aef37300477e3ca6517b13361e7b47a0162bda41371a65982c0ebe1b297',
  'buttonSitOnOff/Button Handler SitOnOff.lsl': 'bed68fcaf177c8e1c19d026ad14b38c8a4349b6e66d958d6d888a8795683b52d',
  'buttonSitOnOff/layout': 'ee1a8a7513df585448269014225041eeaa421064bb9c73f5ff5792a792461d0b',
  'buttonWalk/Button Handler.lsl': '59b8da0e85aafe17e7c10ab4af47d2c8ce4f271eb2074654d8f32e2e8e9db570',
  'buttonWalk/layout': 'd7ff187375b443fab8a8db7a7954d2c8812273728239db59d670819eef420600',
  'Cache.lsl': 'f2defb40e957fa9c7f53d7f5b1b79180e3c0d7617df06a2deac2946f7242d6a7',
  'Documentation/Changelog': '829ee9ab154b06b9f83056adb58355ec19aec96b9b0ab265080f77c740cbea9b',
  'Empty': 'bad4094722a0e2456feb116a8b81423fe804417c28ea6b71fd26d614eb0e0fb0',
  'Position Handler.lsl': '0d1f13a82629be045df8e343a72db25fd6fba1e7cd40cf92283ea9c87b8e78bb',
  'ZHAOII Main Animation Overrider.lsl': '749f7165c929ca3d6a8d46f301c141a0376dafe5171f18b7cc2dcb8d2709233d',
}

const ownFiles = ['COPYING', 'SOURCE.md', '.gitattributes']

describe('vendored ZHAOII files match SVN r4 byte for byte', () => {
  it.each(Object.entries(hashes))('%s', (path, hash) => {
    const bytes = readFileSync(new URL(path, vendorDir))
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(hash)
  })

  it('holds no other files', () => {
    const found = readdirSync(vendorDir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => relative(fileURLToPath(vendorDir), join(entry.parentPath, entry.name)))
    expect(found.sort()).toEqual([...Object.keys(hashes), ...ownFiles].sort())
  })
})
