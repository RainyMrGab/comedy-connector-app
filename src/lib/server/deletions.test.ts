import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '$server/db';
import {
	contactMessages,
	entityTags,
	personalProfiles,
	reactions,
	tags,
	teamCoaches,
	teamMembers,
	teams,
	users
} from '$server/db/schema';
import { addMember, createTeam, createUser } from '../../tests/fixtures';
import { deleteTeam, getTeamDeletionSummary } from './deletions';

beforeEach(async () => {
	await db.delete(contactMessages);
	await db.delete(reactions);
	await db.delete(entityTags);
	await db.delete(tags);
	await db.delete(teams);
	await db.delete(users);
});

/** A team with one of everything that hangs off it. */
async function createFullTeam(slug: string, ownerId: string, memberProfileId: string, fanId: string) {
	const team = await createTeam(slug, { createdByUserId: ownerId });
	await addMember(team.id, { profileId: memberProfileId });
	await addMember(team.id, { memberName: 'Alum', isCurrent: false });
	await addMember(team.id, { memberName: 'Invited', inviteEmail: 'i@test.local', approvalStatus: 'pending' });
	await addMember(team.id, { memberName: 'Declined', approvalStatus: 'rejected' });
	await db.insert(teamCoaches).values({ teamId: team.id, coachName: 'Coach', approvalStatus: 'approved' });

	await db.insert(tags).values({ name: 'indie', domain: 'team', status: 'approved' }).onConflictDoNothing();
	const [tag] = await db.select().from(tags).where(eq(tags.name, 'indie'));
	await db.insert(entityTags).values({ tagId: tag.id, entityId: team.id, domain: 'team' });
	await db.insert(reactions).values({ entityId: team.id, entityType: 'team', reactionType: 'like', userId: fanId });
	await db.insert(contactMessages).values({
		recipientType: 'team',
		recipientId: team.id,
		senderUserId: fanId,
		subject: 'Hi',
		message: 'Book us?'
	});
	return team;
}

describe('deleting a team', () => {
	async function setup() {
		const owner = await createUser('owner');
		const member = await createUser('member');
		const fan = await createUser('fan');
		const team = await createFullTeam('the-team', owner.user.id, member.profile!.id, fan.user.id);
		const other = await createFullTeam('other-team', owner.user.id, member.profile!.id, fan.user.id);
		return { owner, member, fan, team, other };
	}

	it('summarizes what will be removed', async () => {
		const { team } = await setup();
		expect(await getTeamDeletionSummary(team.id)).toEqual({
			members: 1,
			alumni: 1,
			coaches: 1,
			invitations: 1,
			tags: 1,
			reactions: 1,
			messages: 1
		});
	});

	it('removes the team and everything that refers to it, and nothing else', async () => {
		const { owner, team, other } = await setup();

		await deleteTeam(team.id, owner.user.id);

		expect((await db.select().from(teams)).map((t) => t.id)).toEqual([other.id]);
		for (const rows of [
			(await db.select({ id: teamMembers.teamId }).from(teamMembers)),
			(await db.select({ id: teamCoaches.teamId }).from(teamCoaches)),
			(await db.select({ id: entityTags.entityId }).from(entityTags)),
			(await db.select({ id: reactions.entityId }).from(reactions)),
			(await db.select({ id: contactMessages.recipientId }).from(contactMessages))
		]) {
			expect(new Set(rows.map((r) => r.id))).toEqual(new Set([other.id]));
		}
		expect(await db.select().from(tags)).toHaveLength(1);
		expect(await db.select().from(personalProfiles)).toHaveLength(3);
	});

	it('refuses anyone but the owner, including members and admins', async () => {
		const { member, fan, team } = await setup();
		await db.update(users).set({ admin: true }).where(eq(users.id, fan.user.id));

		for (const user of [member.user, fan.user]) {
			await expect(deleteTeam(team.id, user.id)).rejects.toMatchObject({ status: 403 });
		}
		expect(await db.select().from(teams)).toHaveLength(2);
	});

	it('refuses an unclaimed team, which has no owner', async () => {
		const { member } = await setup();
		const stub = await createTeam('stub', { status: 'stub' });
		await expect(deleteTeam(stub.id, member.user.id)).rejects.toMatchObject({ status: 403 });
	});

	it('reports a team that is already gone', async () => {
		const { owner, team } = await setup();
		await deleteTeam(team.id, owner.user.id);
		await expect(deleteTeam(team.id, owner.user.id)).rejects.toMatchObject({ status: 404 });
	});
});
