import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '$server/db';
import { teams, users, type Team, type User } from '$server/db/schema';
import { addMember, createTeam, createUser } from '../../../../tests/fixtures';
import { load as loadEdit } from '../edit/+page.server';
import { actions, load } from './+page.server';

let team: Team;
let owner: User;
let member: User;

beforeEach(async () => {
	await db.delete(teams);
	await db.delete(users);
	owner = (await createUser('owner')).user;
	const memberRow = await createUser('member');
	member = memberRow.user;
	team = await createTeam('the-team', { createdByUserId: owner.id });
	await addMember(team.id, { profileId: memberRow.profile!.id });
});

function event(user: User | null, slug = team.slug) {
	return { params: { slug }, locals: { user }, url: new URL(`http://localhost/teams/${slug}/delete`) };
}
const review = (user: User | null, slug?: string) => load(event(user, slug) as unknown as Parameters<typeof load>[0]);
const submit = (user: User | null, slug?: string) =>
	actions.default(event(user, slug) as unknown as Parameters<typeof actions.default>[0]);

describe('team delete page', () => {
	it('shows the owner what will be deleted', async () => {
		await expect(review(owner)).resolves.toMatchObject({
			team: { name: 'the-team' },
			summary: { members: 1 }
		});
	});

	it('blocks members and sends signed-out visitors to log in', async () => {
		await expect(review(member)).rejects.toMatchObject({ status: 403 });
		await expect(review(null)).rejects.toMatchObject({
			status: 302,
			location: '/login?returnTo=%2Fteams%2Fthe-team%2Fdelete'
		});
		await expect(review(owner, 'nope')).rejects.toMatchObject({ status: 404 });
	});

	it('deletes the team and goes to the team list', async () => {
		expect(await submit(owner)).toEqual({
			message: 'the-team was deleted.',
			warning: undefined,
			redirectTo: '/teams'
		});
		expect(await db.select().from(teams)).toHaveLength(0);
	});

	it('refuses a direct request from anyone else', async () => {
		expect(await submit(member)).toMatchObject({ status: 403, data: { error: expect.any(String) } });
		expect(await submit(null)).toMatchObject({ status: 401 });
		expect(await submit(owner, 'nope')).toMatchObject({ status: 404 });
		expect(await db.select().from(teams)).toHaveLength(1);
	});

	it('offers the danger zone to the owner only', async () => {
		const edit = (user: User) => loadEdit(event(user) as unknown as Parameters<typeof loadEdit>[0]);
		await expect(edit(owner)).resolves.toMatchObject({ isOwner: true });
		await expect(edit(member)).resolves.toMatchObject({ isOwner: false });
	});
});
