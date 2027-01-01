import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '$server/db';
import {
	coachProfiles,
	contactMessages,
	entityTags,
	performerProfiles,
	personalProfiles,
	reactions,
	tags,
	teamCoaches,
	teamMembers,
	teams,
	users
} from '$server/db/schema';
import { deleteAuthUser } from '$server/supabase';
import { addMember, createTeam, createUser } from '../../tests/fixtures';
import { deleteAccount, getAccountDeletionSummary } from './deletions';

vi.mock('$server/supabase', () => ({ deleteAuthUser: vi.fn() }));
vi.mock('$server/uploads', () => ({ getUploadPath: () => null, removeUnusedUploads: vi.fn() }));

beforeEach(async () => {
	vi.mocked(deleteAuthUser).mockReset();
	await db.delete(contactMessages);
	await db.delete(entityTags);
	await db.delete(tags);
	await db.delete(teams);
	await db.delete(users);
});

/** Kermit owns two teams, and is an accepted or invited member elsewhere. */
async function setup() {
	const kermit = await createUser('kermit');
	const piggy = await createUser('piggy');
	const fozzie = await createUser('fozzie');
	const kermitId = kermit.profile!.id;

	const [performer] = await db.insert(performerProfiles).values({ profileId: kermitId }).returning();
	const [coach] = await db.insert(coachProfiles).values({ profileId: kermitId }).returning();
	const [piggyPerformer] = await db.insert(performerProfiles).values({ profileId: piggy.profile!.id }).returning();

	const allStars = await createTeam('all-stars', {
		createdByUserId: kermit.user.id,
		primaryContactProfileId: kermitId
	});
	await addMember(allStars.id, { profileId: kermitId });
	await addMember(allStars.id, { profileId: piggy.profile!.id });

	const rainbow = await createTeam('rainbow', { createdByUserId: kermit.user.id });
	await addMember(rainbow.id, { profileId: piggy.profile!.id });

	const fozzies = await createTeam('fozzies', { createdByUserId: fozzie.user.id });

	const [tag] = await db.insert(tags).values({ name: 'ucb', domain: 'performer', status: 'approved', suggestedByUserId: kermit.user.id }).returning();
	for (const entityId of [performer.id, piggyPerformer.id]) {
		await db.insert(entityTags).values({ tagId: tag.id, entityId, domain: 'performer' });
	}
	await db.insert(reactions).values([
		{ entityId: performer.id, entityType: 'performer', reactionType: 'like', userId: piggy.user.id },
		{ entityId: coach.id, entityType: 'coach', reactionType: 'like', userId: piggy.user.id },
		{ entityId: piggyPerformer.id, entityType: 'performer', reactionType: 'like', userId: kermit.user.id },
		{ entityId: piggyPerformer.id, entityType: 'performer', reactionType: 'like', userId: fozzie.user.id }
	]);
	const message = { recipientType: 'personal_profile' as const, subject: 'Hi', message: 'Hello' };
	await db.insert(contactMessages).values([
		{ ...message, recipientId: kermitId, senderUserId: piggy.user.id },
		{ ...message, recipientId: piggy.profile!.id, senderUserId: kermit.user.id },
		{ ...message, recipientId: piggy.profile!.id, senderUserId: fozzie.user.id }
	]);

	return { kermit, piggy, fozzie, allStars, rainbow, fozzies };
}

type Setup = Awaited<ReturnType<typeof setup>>;
const choose = (s: Setup, allStars: string, rainbow: string) =>
	new Map([
		[s.allStars.id, allStars],
		[s.rainbow.id, rainbow]
	]);

async function everything() {
	return Promise.all(
		[users, personalProfiles, performerProfiles, coachProfiles, teams, teamMembers, teamCoaches, entityTags, reactions, contactMessages].map(
			(table) => db.select().from(table as typeof users).orderBy((table as typeof users).id)
		)
	);
}

describe('deleting an account', () => {
	it('removes the login, profiles and attached data, and leaves other people alone', async () => {
		const s = await setup();

		await deleteAccount(s.kermit.user.id, choose(s, s.piggy.profile!.id, 'delete'));

		expect(deleteAuthUser).toHaveBeenCalledExactlyOnceWith('identity-kermit');
		expect((await db.select().from(users)).map((u) => u.email).sort()).toEqual(['fozzie@test.local', 'piggy@test.local']);
		expect((await db.select().from(personalProfiles)).map((p) => p.slug).sort()).toEqual(['fozzie', 'piggy']);
		expect(await db.select().from(performerProfiles)).toHaveLength(1);
		expect(await db.select().from(coachProfiles)).toHaveLength(0);
		expect(await db.select().from(entityTags)).toHaveLength(1);
		expect((await db.select().from(reactions)).map((r) => r.userId)).toEqual([s.fozzie.user.id]);
		expect((await db.select().from(contactMessages)).map((m) => m.senderUserId)).toEqual([s.fozzie.user.id]);
		expect(await db.select().from(tags)).toMatchObject([{ name: 'ucb', suggestedByUserId: null }]);
	});

	it('transfers one team and deletes the other', async () => {
		const s = await setup();

		await deleteAccount(s.kermit.user.id, choose(s, s.piggy.profile!.id, 'delete'));

		const left = await db.select().from(teams).orderBy(teams.slug);
		expect(left.map((t) => t.slug)).toEqual(['all-stars', 'fozzies']);
		expect(left[0]).toMatchObject({
			createdByUserId: s.piggy.user.id,
			primaryContactProfileId: s.piggy.profile!.id
		});
	});

	it('keeps a different primary contact when transferring', async () => {
		const s = await setup();
		await db.update(teams).set({ primaryContactProfileId: s.fozzie.profile!.id }).where(eq(teams.id, s.allStars.id));
		await deleteAccount(s.kermit.user.id, choose(s, s.piggy.profile!.id, 'delete'));
		const [team] = await db.select().from(teams).where(eq(teams.id, s.allStars.id));
		expect(team.primaryContactProfileId).toBe(s.fozzie.profile!.id);
	});

	it('leaves their current name on rosters as plain text, without the invitation details', async () => {
		const s = await setup();
		const profileId = s.kermit.profile!.id;
		const invite = { inviteEmail: 'kermit@test.local', inviteToken: 'secret' };
		const alum = await addMember(s.fozzies.id, { profileId, memberName: 'Old Name', isCurrent: false, startYear: 2019, ...invite });
		await db.insert(teamCoaches).values({ teamId: s.fozzies.id, profileId, approvalStatus: 'approved', ...invite });

		await deleteAccount(s.kermit.user.id, choose(s, s.piggy.profile!.id, 'delete'));

		const plain = { profileId: null, inviteEmail: null, inviteToken: null, approvalStatus: 'approved' };
		expect(await db.select().from(teamMembers).where(eq(teamMembers.id, alum.id))).toMatchObject([
			{ ...plain, memberName: 'kermit', isCurrent: false, startYear: 2019 }
		]);
		expect(await db.select().from(teamCoaches)).toMatchObject([{ ...plain, coachName: 'kermit' }]);
	});

	it('removes roles they never accepted and invitations to either of their addresses', async () => {
		const s = await setup();
		const profileId = s.kermit.profile!.id;
		await db.update(personalProfiles).set({ contactEmail: 'Frog@Swamp.test' }).where(eq(personalProfiles.id, profileId));
		await addMember(s.fozzies.id, { profileId, approvalStatus: 'pending' });
		await addMember(s.fozzies.id, { profileId, approvalStatus: 'rejected' });
		await addMember(s.fozzies.id, { memberName: 'K', inviteEmail: 'kermit@test.local', approvalStatus: 'pending' });
		await db.insert(teamCoaches).values({ teamId: s.fozzies.id, coachName: 'K', inviteEmail: 'frog@swamp.test' });
		const other = await addMember(s.fozzies.id, { memberName: 'G', inviteEmail: 'gonzo@test.local', approvalStatus: 'pending' });

		await deleteAccount(s.kermit.user.id, choose(s, s.piggy.profile!.id, 'delete'));

		const left = await db.select().from(teamMembers).where(eq(teamMembers.teamId, s.fozzies.id));
		expect(left.map((m) => m.id)).toEqual([other.id]);
		expect(await db.select().from(teamCoaches)).toHaveLength(0);
	});

	it('works for a login with no profile', async () => {
		const { user } = await createUser('newcomer', { profile: false });
		await deleteAccount(user.id, new Map());
		expect(await db.select().from(users)).toHaveLength(0);
		expect(deleteAuthUser).toHaveBeenCalledWith('identity-newcomer');
	});
});

describe('refusing an account delete', () => {
	async function expectRefused(s: Setup, choices: Map<string, string>, status: number) {
		const before = await everything();
		await expect(deleteAccount(s.kermit.user.id, choices)).rejects.toMatchObject({ status });
		expect(await everything()).toEqual(before);
		expect(deleteAuthUser).not.toHaveBeenCalled();
	}

	it('needs a choice for every owned team, and only those', async () => {
		const s = await setup();
		await expectRefused(s, new Map(), 409);
		await expectRefused(s, new Map([[s.allStars.id, 'delete']]), 409);
		await expectRefused(s, new Map([[s.allStars.id, 'delete'], [s.fozzies.id, 'delete']]), 409);
		await expectRefused(s, new Map([...choose(s, 'delete', 'delete'), [s.fozzies.id, 'delete']]), 409);
	});

	it.each([
		['not on the team', {}],
		['an alum', { isCurrent: false }],
		['pending', { approvalStatus: 'pending' as const }],
		['rejected', { approvalStatus: 'rejected' as const }]
	])('will not hand a team to someone who is %s', async (_, membership) => {
		const s = await setup();
		if (Object.keys(membership).length) {
			await addMember(s.allStars.id, { profileId: s.fozzie.profile!.id, ...membership });
		}
		// The other team is a valid delete, so this also proves that nothing is half done.
		await expectRefused(s, choose(s, s.fozzie.profile!.id, 'delete'), 409);
	});

	it('will not hand a team to the departing owner', async () => {
		const s = await setup();
		await expectRefused(s, choose(s, s.kermit.profile!.id, 'delete'), 409);
	});

	it('changes nothing if the login cannot be deleted', async () => {
		const s = await setup();
		const before = await everything();
		vi.mocked(deleteAuthUser).mockRejectedValue(new Error('Supabase is down'));
		await expect(
			deleteAccount(s.kermit.user.id, choose(s, s.piggy.profile!.id, 'delete'))
		).rejects.toThrow('Supabase is down');
		expect(await everything()).toEqual(before);
	});
});

describe('account delete summary', () => {
	it('lists the data, the owned teams and who could take them over', async () => {
		const s = await setup();
		await addMember(s.rainbow.id, { profileId: s.fozzie.profile!.id, isCurrent: false });
		await db.delete(teamMembers).where(eq(teamMembers.profileId, s.piggy.profile!.id));
		await addMember(s.allStars.id, { profileId: s.piggy.profile!.id });
		await addMember(s.fozzies.id, { profileId: s.kermit.profile!.id });
		await db.insert(teamCoaches).values({ teamId: s.fozzies.id, profileId: s.kermit.profile!.id, approvalStatus: 'approved' });

		expect(await getAccountDeletionSummary(s.kermit.user.id)).toMatchObject({
			profileName: 'kermit',
			hasPerformerProfile: true,
			hasCoachProfile: true,
			reactionsGiven: 1,
			reactionsReceived: 2,
			messagesSent: 1,
			messagesReceived: 1,
			ownedTeams: [
				{ name: 'all-stars', candidates: [{ name: 'piggy' }] },
				{ name: 'rainbow', candidates: [] }
			],
			rosterTeams: [{ name: 'all-stars' }, { name: 'fozzies' }]
		});
	});

	it('handles a login with no profile', async () => {
		const { user } = await createUser('newcomer', { profile: false });
		expect(await getAccountDeletionSummary(user.id)).toEqual({
			profileName: null,
			hasPerformerProfile: false,
			hasCoachProfile: false,
			reactionsGiven: 0,
			reactionsReceived: 0,
			messagesSent: 0,
			messagesReceived: 0,
			ownedTeams: [],
			rosterTeams: []
		});
	});
});
