import { vi } from 'vitest';

// Every test file gets its own in-process Postgres in place of the Supabase connection.
vi.mock('$server/db', async () => {
	const { createTestDb } = await import('./db');
	return { db: await createTestDb() };
});
