import { describe, expect, it } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import * as s from './schema'
import { textEqualsAny } from './text-any'

const render = (values: readonly string[]) => new PgDialect().sqlToQuery(textEqualsAny(s.image.contentSha256, values))

describe('textEqualsAny', () => {
  it('binds every value as one array parameter', () => {
    const query = render(['a', 'b', 'c'])
    expect(query.sql).toBe('"image"."content_sha256" = any($1::text[])')
    expect(query.params).toEqual([['a', 'b', 'c']])
  })

  it('stays at one parameter past the Postgres limit of 65,535', () => {
    const values = Array.from({ length: 70_000 }, (_, index) => String(index))
    const query = render(values)
    expect(query.params).toHaveLength(1)
    expect(query.params[0]).toHaveLength(70_000)
  })

  it('does not share the caller array', () => {
    const values = ['a']
    const query = render(values)
    values.push('b')
    expect(query.params).toEqual([['a']])
  })
})
