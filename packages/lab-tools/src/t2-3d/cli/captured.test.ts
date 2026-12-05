import { expect, it, vi } from 'vitest'

import { capturedMotion3d } from './captured'

it('refuses --out with --zeroeggs, so the relaxed stands only reach the path that Git ignores', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const context = { cwd: '/home/user/airi', repoRoot: '/home/user/airi', signal: new AbortController().signal }

  expect(await capturedMotion3d(['build', '--reference', 'a', '--zeroeggs', 'b', '--out', 'c.json'], context)).toBe(2)
  expect(error).toHaveBeenCalledWith(expect.stringContaining('Usage'))
})
