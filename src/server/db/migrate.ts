import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const MIGRATION_LOCK_KEY = 7_204_311_902; // arbitrary constant shared by every instance

export interface MigrationResult {
  applied: string[];
  skipped: number;
}

export function defaultMigrationsDir(): string {
  // Works from both src/ (tsx) and build/ (compiled): migrations are copied next to the compiled file.
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
}

/**
 * Applies pending .sql migrations in lexical order, each in its own transaction, under a
 * PostgreSQL advisory lock so concurrent starters cannot race. Applied files are checksummed;
 * a changed applied file aborts startup instead of silently diverging.
 */
export async function migrate(connectionString: string, dir = defaultMigrationsDir(), log: (m: string) => void = () => {}): Promise<MigrationResult> {
  const client = new pg.Client({ connectionString, application_name: 'absolute-desk-migrator' });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const files = (await readdir(dir)).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
    const { rows } = await client.query<{ name: string; checksum: string }>('SELECT name, checksum FROM schema_migrations');
    const applied = new Map(rows.map((r) => [r.name, r.checksum]));
    const result: MigrationResult = { applied: [], skipped: 0 };
    for (const file of files) {
      const sql = await readFile(path.join(dir, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const existing = applied.get(file);
      if (existing) {
        if (existing !== checksum) throw new Error(`Migration ${file} was modified after it was applied`);
        result.skipped++;
        continue;
      }
      log(`applying migration ${file}`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [file, checksum]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`, { cause: err });
      }
      result.applied.push(file);
    }
    const unknown = [...applied.keys()].filter((n) => !files.includes(n));
    if (unknown.length) log(`database has migrations unknown to this version: ${unknown.join(', ')}`);
    return result;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => {});
    await client.end();
  }
}
