import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '$server/db';
import { teams, users, type Team, type User } from '$server/db/schema';
import { addMember, createTeam, createUser } from '../../../tests/fixtures';
import { actions, load } from './+page.server';

vi.mock('$server/supabase', () => ({ deleteAuthUser: vi.fn() }));
vi.mock('$server/uploads', () => ({ getUploadPath: () => null, removeUnusedUploads: vi.fn() }));

const signOut = vi.fn();
let owner: User;
let successor: { user: User; profileId: string };
let team: Team;

beforeEach(async () => {
	signOut.mockReset();
	await db.delete(teams);
	await db.delete(users);
	owner = (await createUser('owner')).user;
	const row = await createUser('successor');
	successor = { user: row.user, profileId: row.profile!.id };
	team = await createTeam('the-team', { createdByUserId: owner.id });
	await addMember(team.id, { profileId: successor.profileId });
});

function event(user: User | null, fields: Record<string, string> = {}) {
	const url = new URL('http://localhost/account/delete');
	return {
		url,
		request: new Request(url, { method: 'POST', body: new URLSearchParams(fields) }),
		locals: { user, supabase: { auth: { signOut } } }
	};
}
const submit = (user: User | null, fields?: Record<string, string>) =>
	actions.default(event(user, fields) as unknown as Parameters<typeof actions.default>[0]);

describe('account delete page', () => {
	it('shows the summary, and sends signed-out visitors to log in', async () => {
		const review = (user: User | null) => load(event(user) as unknown as Parameters<typeof load>[0]);
		await expect(review(owner)).resolves.toMatchObject({
			email: 'owner@test.local',
			summary: { ownedTeams: [{ name: 'the-team', candidates: [{ name: 'successor' }] }] }
		});
		await expect(review(null)).rejects.toMatchObject({ status: 302 });
	});

	it('deletes the account, hands over the team and signs out', async () => {
		expect(await submit(owner, { [`team:${team.id}`]: successor.profileId })).toMatchObject({ redirectTo: '/' });
		expect(await db.select().from(users)).toHaveLength(1);
		expect(await db.select().from(teams)).toMatchObject([{ createdByUserId: successor.user.id }]);
		expect(signOut).toHaveBeenCalledWith({ scope: 'local' });
	});

	it('still succeeds if the session cannot be cleared', async () => {
		signOut.mockRejectedValue(new Error('offline'));
		vi.spyOn(console, 'error').mockImplementationOnce(() => {});
		expect(await submit(owner, { [`team:${team.id}`]: 'delete' })).toMatchObject({ redirectTo: '/' });
	});

	it('refuses without a choice for each team, and keeps the session', async () => {
		expect(await submit(owner)).toMatchObject({ status: 409, data: { error: expect.any(String) } });
		expect(await submit(owner, { [`team:${team.id}`]: '' })).toMatchObject({ status: 409 });
		expect(await submit(null)).toMatchObject({ status: 401 });
		expect(await db.select().from(users)).toHaveLength(2);
		expect(signOut).not.toHaveBeenCalled();
	});
});
