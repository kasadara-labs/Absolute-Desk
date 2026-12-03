// Copies non-TypeScript server assets (SQL migrations) next to the compiled output.
import { cpSync, mkdirSync } from 'node:fs';

mkdirSync('build/server/db/migrations', { recursive: true });
cpSync('src/server/db/migrations', 'build/server/db/migrations', { recursive: true });
