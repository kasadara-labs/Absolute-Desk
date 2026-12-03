import { execFileSync } from 'node:child_process';
import pg from 'pg';

// Starts a disposable PostgreSQL container unless ABSOLUTE_DESK_TEST_DATABASE_URL points at one
// (as in the Compose test profile). Tests never touch a non-test database.
const IMAGE = process.env.ABSOLUTE_DESK_TEST_PG_IMAGE ?? 'postgres:18.7-alpine';

export default async function setup(): Promise<() => void> {
  if (process.env.ABSOLUTE_DESK_TEST_DATABASE_URL) return () => {};
  const name = `absolute-desk-test-${process.pid}`;
  execFileSync('docker', ['run', '-d', '--rm', '--name', name, '-e', 'POSTGRES_PASSWORD=test', '-e', 'POSTGRES_USER=test', '-p', '127.0.0.1::5432', '--tmpfs', '/var/lib/postgresql', IMAGE], { stdio: 'pipe' });
  const port = execFileSync('docker', ['port', name, '5432/tcp']).toString().trim().split(':').pop();
  const url = `postgres://test:test@127.0.0.1:${port}/postgres`;
  for (let i = 0; i < 60; i++) {
    const c = new pg.Client({ connectionString: url });
    try {
      await c.connect();
      await c.query('SELECT 1');
      await c.end();
      break;
    } catch {
      await c.end().catch(() => {});
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  process.env.ABSOLUTE_DESK_TEST_DATABASE_URL = url;
  return () => {
    execFileSync('docker', ['rm', '-f', name], { stdio: 'pipe' });
  };
}
