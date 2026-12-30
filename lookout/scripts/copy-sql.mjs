// tsc does not copy .sql files, and the compiled server reads migrations at runtime.
import { cpSync } from 'node:fs';

cpSync('server/db/migrations', 'dist/server/db/migrations', { recursive: true });
