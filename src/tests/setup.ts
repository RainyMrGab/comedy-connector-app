import { vi } from 'vitest';

// Every test file gets its own in-process Postgres in place of the Supabase connection.
vi.mock('$server/db', async () => {
	const { createTestDb } = await import('./db');
	return { db: await createTestDb() };
});

// No test may send real email. Tests that care about it inspect this mock.
vi.mock('$lib/services/email', () => ({
	emailService: { send: vi.fn(async () => ({ success: true })) }
}));
