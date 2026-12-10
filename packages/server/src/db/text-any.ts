/**
 * @module db/text-any
 * Membership in a list of text values, sent to Postgres as one array parameter.
 *
 * drizzle's `inArray` binds one parameter per value, and Postgres refuses a statement with more
 * than 65,535 bound parameters. A lookup sized by a whole table (every published image) or a whole
 * chain's list (about 133,000 Ethereum tokens) passes that limit, and the query fails outright.
 * `column = any($1::text[])` binds the values as one parameter, so its size never matters.
 */
import { sql, type SQL } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

/**
 * A condition true when `column` equals one of `values`.
 *
 * @param column A text column.
 * @param values The values to match. An empty list matches nothing.
 */
export const textEqualsAny = (column: AnyPgColumn, values: readonly string[]): SQL =>
  sql`${column} = any(${sql.param([...values])}::text[])`
