import { describe, expect, it } from 'vitest'

import { nextVersion } from '../../scripts/bump-version.mjs'

describe('bump-version', () => {
  it.each([
    ['3.2.15.8', '3.2.17', '3.2.17.0'],
    ['3.2.17', '3.2.17', '3.2.17.0'],
    ['3.2.17.0', '3.2.17', '3.2.17.1'],
    ['3.2.17.3', '3.2.18', '3.2.18.0'],
  ])('上游 %s 与当前 %s 组合得到 %s', (current, upstream, expected) => {
    expect(nextVersion(current, upstream)).toBe(expected)
  })
})
