import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import * as schema from '$server/db/schema';

/** In-process Postgres with the real migrations applied, so foreign keys and enums behave as deployed. */
export async function createTestDb() {
	const db = drizzle(new PGlite(), { schema });
	await migrate(db, { migrationsFolder: 'src/lib/server/db/migrations' });
	return db;
}
