import { expect, it, vi } from 'vitest'

import { capturedMotion3d } from './captured'

const context = { cwd: '/home/user/airi', repoRoot: '/home/user/airi', signal: new AbortController().signal }

it('refuses a build without --out, so it never writes into a package', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})

  expect(await capturedMotion3d(['build', '--reference', 'a'], context)).toBe(2)
  expect(error).toHaveBeenCalledWith(expect.stringContaining('Usage'))
})

it('refuses --zeroeggs with an --out that Git would track, so the relaxed stands are never committed', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})

  expect(await capturedMotion3d(['build', '--reference', 'a', '--zeroeggs', 'b', '--out', 'c.json'], context)).toBe(2)
  expect(error).toHaveBeenCalledWith(expect.stringContaining('*.local.*'))
})
