import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '$server/db';
import { coachProfiles, performerProfiles, users, type User } from '$server/db/schema';
import { createUser } from '../../tests/fixtures';
import * as coachPage from './coach/delete/+page.server';
import * as performerPage from './performer/delete/+page.server';

let person: User;
let newcomer: User;

beforeEach(async () => {
	await db.delete(users);
	const row = await createUser('person');
	person = row.user;
	newcomer = (await createUser('newcomer')).user;
	await db.insert(performerProfiles).values({ profileId: row.profile!.id });
	await db.insert(coachProfiles).values({ profileId: row.profile!.id });
});

describe.each([
	{ role: 'performer', page: performerPage, table: performerProfiles },
	{ role: 'coach', page: coachPage, table: coachProfiles }
])('$role profile delete page', ({ role, page, table }) => {
	// Both pages take the same event, so one signature covers them.
	const event = (user: User | null) => ({
		locals: { user },
		url: new URL(`http://localhost/profile/${role}/delete`)
	});
	const review = (user: User | null) => (page.load as (e: unknown) => Promise<unknown>)(event(user));
	const submit = (user: User | null) => (page.actions.default as (e: unknown) => Promise<unknown>)(event(user));

	it('shows what will be deleted', async () => {
		await expect(review(person)).resolves.toEqual({ summary: { tags: 0, reactions: 0, teams: 0 } });
	});

	it('sends people with nothing to delete away', async () => {
		await expect(review(newcomer)).rejects.toMatchObject({ status: 302, location: '/profile' });
		await expect(review(null)).rejects.toMatchObject({ status: 302 });
	});

	it('deletes the profile and returns to the profile page', async () => {
		expect(await submit(person)).toMatchObject({ redirectTo: '/profile' });
		expect(await db.select().from(table)).toHaveLength(0);
	});

	it('refuses when there is nothing to delete', async () => {
		expect(await submit(newcomer)).toMatchObject({ status: 404 });
		expect(await submit(null)).toMatchObject({ status: 401 });
		expect(await db.select().from(table)).toHaveLength(1);
	});
});
