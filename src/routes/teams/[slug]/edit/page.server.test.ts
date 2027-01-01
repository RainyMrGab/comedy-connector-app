import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '$server/db';
import { teams, teamMembers, teamCoaches, users, type Team, type User } from '$server/db/schema';
import { sendTeamInvite, sendTeamRoleAddedNotification } from '$server/email';
import { addMember, createTeam, createUser } from '../../../../tests/fixtures';
import { actions, load } from './+page.server';

vi.mock('$server/email', () => ({
	sendTeamInvite: vi.fn(),
	sendTeamRoleAddedNotification: vi.fn()
}));

type ActionName = keyof typeof actions;

let team: Team;
let memberId: string;
let coachId: string;
let targetProfileId: string;
let people: Record<
	'owner' | 'ownerWithoutProfile' | 'member' | 'pending' | 'rejected' | 'coach' | 'otherTeamMember' | 'stranger' | 'noProfile',
	User
>;

beforeEach(async () => {
	vi.clearAllMocks();
	await db.delete(teams);
	await db.delete(users);

	const owner = await createUser('owner');
	const ownerWithoutProfile = await createUser('owner-without-profile', { profile: false });
	const member = await createUser('member');
	const pending = await createUser('pending');
	const rejected = await createUser('rejected');
	const coach = await createUser('coach');
	const otherTeamMember = await createUser('other-team-member');
	const stranger = await createUser('stranger');
	const noProfile = await createUser('no-profile', { profile: false });
	const target = await createUser('target');
	targetProfileId = target.profile!.id;

	// The owner is deliberately not on the roster, so ownership alone must grant access.
	team = await createTeam('the-team', { createdByUserId: owner.user.id });
	await addMember(team.id, { profileId: member.profile!.id });
	await addMember(team.id, { profileId: pending.profile!.id, approvalStatus: 'pending' });
	await addMember(team.id, { profileId: rejected.profile!.id, approvalStatus: 'rejected' });
	memberId = (await addMember(team.id, { memberName: 'Name Only' })).id;
	const [coachRow] = await db
		.insert(teamCoaches)
		.values({ teamId: team.id, profileId: coach.profile!.id, approvalStatus: 'approved' })
		.returning();
	coachId = coachRow.id;

	const otherTeam = await createTeam('other-team');
	await addMember(otherTeam.id, { profileId: otherTeamMember.profile!.id });
	await createTeam('owned-without-profile', { createdByUserId: ownerWithoutProfile.user.id });

	people = {
		owner: owner.user,
		ownerWithoutProfile: ownerWithoutProfile.user,
		member: member.user,
		pending: pending.user,
		rejected: rejected.user,
		coach: coach.user,
		otherTeamMember: otherTeamMember.user,
		stranger: stranger.user,
		noProfile: noProfile.user
	};
});

/** A valid submission for each action, so only the permission check can make it fail. */
function validForm(name: string): Record<string, string> {
	const forms: Record<string, Record<string, string>> = {
		updateTeam: { name: 'Renamed Team' },
		addMember: { profileId: targetProfileId },
		inviteMember: { inviteName: 'Invited', inviteEmail: 'invited@test.local' },
		removeMember: { memberId },
		setMemberStatus: { memberId, isCurrent: 'false' },
		addCoach: { profileId: targetProfileId },
		inviteCoach: { inviteName: 'Invited', inviteEmail: 'invited@test.local' },
		removeCoach: { coachId },
		setCoachStatus: { coachId, isCurrent: 'false' }
	};
	return forms[name];
}

/** Run an action the way SvelteKit does, returning a redirect instead of throwing it. */
async function submit(name: ActionName, user: User | null, slug = team.slug) {
	const body = new URLSearchParams(validForm(String(name)));
	const request = new Request(`http://localhost/teams/${slug}/edit`, { method: 'POST', body });
	const event = { request, params: { slug }, locals: { user } };
	try {
		return await actions[name](event as unknown as Parameters<(typeof actions)[ActionName]>[0]);
	} catch (thrown) {
		return thrown;
	}
}

async function snapshot() {
	return {
		teams: await db.select().from(teams).orderBy(teams.id),
		members: await db.select().from(teamMembers).orderBy(teamMembers.id),
		coaches: await db.select().from(teamCoaches).orderBy(teamCoaches.id)
	};
}

const actionNames = Object.keys(actions) as ActionName[];
const outsiders = ['pending', 'rejected', 'coach', 'otherTeamMember', 'stranger', 'noProfile'] as const;

describe.each(actionNames)('team edit action: %s', (name) => {
	// A new action without a form here must not slip past the permission tests.
	it('has a valid form to test with', () => {
		expect(validForm(String(name))).toBeDefined();
	});

	it.each(outsiders)('refuses a user who is: %s', async (who) => {
		const before = await snapshot();

		expect(await submit(name, people[who])).toMatchObject({ status: 403 });

		expect(await snapshot()).toEqual(before);
		expect(sendTeamInvite).not.toHaveBeenCalled();
		expect(sendTeamRoleAddedNotification).not.toHaveBeenCalled();
	});

	it('refuses a signed-out visitor', async () => {
		const before = await snapshot();
		expect(await submit(name, null)).toMatchObject({ status: 401 });
		expect(await snapshot()).toEqual(before);
	});

	it('returns 404 for an unknown team', async () => {
		expect(await submit(name, people.owner, 'no-such-team')).toMatchObject({ status: 404 });
	});

	it.each(['owner', 'member'] as const)('allows the %s', async (who) => {
		const before = await snapshot();
		const result = await submit(name, people[who]);

		if (name === 'updateTeam') {
			expect(result).toMatchObject({ status: 302, location: '/teams/renamed-team' });
		} else {
			expect(result).toMatchObject({ success: true });
		}
		expect(await snapshot()).not.toEqual(before);
	});
});

describe('team edit permissions', () => {
	it('allows an owner who has no profile', async () => {
		expect(await submit('updateTeam', people.ownerWithoutProfile, 'owned-without-profile')).toMatchObject({
			status: 302
		});
	});

	it('leaves members of other teams alone', async () => {
		const [otherTeam] = await db.select().from(teams).where(eq(teams.slug, 'other-team'));
		const [otherMember] = await db.select().from(teamMembers).where(eq(teamMembers.teamId, otherTeam.id));
		memberId = otherMember.id;

		await submit('removeMember', people.owner);

		expect(await db.select().from(teamMembers).where(eq(teamMembers.id, otherMember.id))).toHaveLength(1);
	});

	it.each(['owner', 'member'] as const)('loads the page for the %s', async (who) => {
		const url = new URL(`http://localhost/teams/${team.slug}/edit`);
		const event = { params: { slug: team.slug }, locals: { user: people[who] }, url };
		await expect(load(event as unknown as Parameters<typeof load>[0])).resolves.toMatchObject({
			team: { id: team.id }
		});
	});

	it.each(outsiders)('blocks the page for a user who is: %s', async (who) => {
		const url = new URL(`http://localhost/teams/${team.slug}/edit`);
		const event = { params: { slug: team.slug }, locals: { user: people[who] }, url };
		await expect(load(event as unknown as Parameters<typeof load>[0])).rejects.toMatchObject({ status: 403 });
	});
});
