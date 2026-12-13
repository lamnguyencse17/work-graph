import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import type { z } from "zod";

/**
 * The `CHECK` list for a column, generated from the contract enum that guards it.
 *
 * Each of these was a hand-written string list beside a Drizzle table, and the
 * two drifted the way two lists do: a value added to the contract was refused by
 * SQLite, which surfaces at insert time as a constraint error naming a column
 * rather than a value. Generating the SQL from the schema means the database
 * refuses exactly what the engine refuses.
 *
 * The values come from a schema, never from input, but a quote in one would end
 * the quote and close the list, so the shape is checked before it is inlined.
 */
export function sqlIn(
  column: AnyColumn,
  schema:
    Pick<z.ZodEnum<never>, "options"> | { readonly options: readonly string[] },
): SQL {
  const values = [...schema.options];
  if (values.length === 0) {
    throw new Error("sqlIn needs at least one value.");
  }
  for (const value of values) {
    if (!/^[a-z0-9_.:-]+$/i.test(value)) {
      throw new Error(
        `sqlIn cannot inline the value ${JSON.stringify(value)}.`,
      );
    }
  }
  const list = values.map((value) => `'${value}'`).join(", ");
  return sql`${column} in (${sql.raw(list)})`;
}

/**
 * The same list as a bare `('a','b')` fragment, for the constraints that compare
 * with `in` rather than a `check(...)` expression.
 */
export function sqlList(values: readonly string[]): SQL {
  if (values.length === 0) {
    throw new Error("sqlList needs at least one value.");
  }
  for (const value of values) {
    if (!/^[a-z0-9_.:-]+$/i.test(value)) {
      throw new Error(`sqlList cannot inline ${JSON.stringify(value)}.`);
    }
  }
  return sql.raw(`(${values.map((value) => `'${value}'`).join(",")})`);
}
