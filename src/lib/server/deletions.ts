/**
 * Permanent deletes for teams, profiles and accounts.
 *
 * Tags, reactions and contact messages point at teams and profiles by a bare id with no foreign
 * key, so the database will not clean them up. Everything here removes them explicitly.
 *
 * Inside a transaction, only use `tx`. The app's pool has a single connection, so a query on `db`
 * would wait forever for the transaction that is waiting on it.
 */
import { fail } from '@sveltejs/kit';
import { db } from '$server/db';
import {
	coachProfiles,
	contactMessages,
	entityTags,
	performerProfiles,
	personalProfiles,
	reactions,
	teamCoaches,
	teamMembers,
	teams
} from '$server/db/schema';
import { and, eq, inArray } from 'drizzle-orm';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A delete that was refused. Nothing was changed, and the message is safe to show the user. */
export class DeletionError extends Error {
	constructor(
		readonly status: 403 | 404 | 409,
		message: string
	) {
		super(message);
	}
}

export async function getTeamDeletionSummary(teamId: string) {
	const [members, coaches, tagCount, reactionCount, messageCount] = await Promise.all([
		db
			.select({ isCurrent: teamMembers.isCurrent, approvalStatus: teamMembers.approvalStatus })
			.from(teamMembers)
			.where(eq(teamMembers.teamId, teamId)),
		db
			.select({ approvalStatus: teamCoaches.approvalStatus })
			.from(teamCoaches)
			.where(eq(teamCoaches.teamId, teamId)),
		db.$count(entityTags, eq(entityTags.entityId, teamId)),
		db.$count(reactions, eq(reactions.entityId, teamId)),
		db.$count(
			contactMessages,
			and(eq(contactMessages.recipientType, 'team'), eq(contactMessages.recipientId, teamId))
		)
	]);

	const approvedMembers = members.filter((m) => m.approvalStatus === 'approved');
	return {
		members: approvedMembers.filter((m) => m.isCurrent).length,
		alumni: approvedMembers.filter((m) => !m.isCurrent).length,
		coaches: coaches.filter((c) => c.approvalStatus === 'approved').length,
		invitations: [...members, ...coaches].filter((r) => r.approvalStatus === 'pending').length,
		tags: tagCount,
		reactions: reactionCount,
		messages: messageCount
	};
}

/** Delete a team. Only its owner may do this. */
export async function deleteTeam(teamId: string, userId: string): Promise<void> {
	await db.transaction(async (tx) => {
		const [team] = await tx.select().from(teams).where(eq(teams.id, teamId)).for('update');
		if (!team) throw new DeletionError(404, 'This team no longer exists.');
		if (team.createdByUserId !== userId) {
			throw new DeletionError(403, 'Only the team owner can delete this team.');
		}
		await removeTeams(tx, [team.id]);
	});
}

export type RoleProfile = 'performer' | 'coach';

/** What deleting a performer or coach profile removes, or null if the user does not have one. */
export async function getRoleProfileDeletionSummary(role: RoleProfile, userId: string) {
	const roleProfile = await findRoleProfile(db, role, userId);
	if (!roleProfile) return null;

	const roster = role === 'performer' ? teamMembers : teamCoaches;
	const [tagCount, reactionCount, teamCount] = await Promise.all([
		db.$count(entityTags, eq(entityTags.entityId, roleProfile.id)),
		db.$count(reactions, eq(reactions.entityId, roleProfile.id)),
		db.$count(
			roster,
			and(eq(roster.profileId, roleProfile.profileId), eq(roster.approvalStatus, 'approved'))
		)
	]);
	return { tags: tagCount, reactions: reactionCount, teams: teamCount };
}

/** Delete a user's performer or coach profile. Their basic profile and team roles stay. */
export async function deleteRoleProfile(role: RoleProfile, userId: string): Promise<void> {
	await db.transaction(async (tx) => {
		const roleProfile = await findRoleProfile(tx, role, userId);
		if (!roleProfile) throw new DeletionError(404, `You don't have a ${role} profile to delete.`);

		await removeTagsAndReactions(tx, [roleProfile.id]);
		const table = role === 'performer' ? performerProfiles : coachProfiles;
		await tx.delete(table).where(eq(table.id, roleProfile.id));
	});
}

async function findRoleProfile(conn: Tx | typeof db, role: RoleProfile, userId: string) {
	const table = role === 'performer' ? performerProfiles : coachProfiles;
	const [row] = await conn
		.select({ id: table.id, profileId: table.profileId })
		.from(table)
		.innerJoin(personalProfiles, eq(table.profileId, personalProfiles.id))
		.where(eq(personalProfiles.userId, userId));
	return row ?? null;
}

/** Remove teams and everything that refers to them. Roster entries go by cascade. */
async function removeTeams(tx: Tx, teamIds: string[]): Promise<void> {
	if (teamIds.length === 0) return;
	await removeTagsAndReactions(tx, teamIds);
	await tx
		.delete(contactMessages)
		.where(
			and(eq(contactMessages.recipientType, 'team'), inArray(contactMessages.recipientId, teamIds))
		);
	await tx.delete(teams).where(inArray(teams.id, teamIds));
}

/** Remove the tags and reactions attached to teams, performer profiles or coach profiles. */
async function removeTagsAndReactions(tx: Tx, entityIds: string[]): Promise<void> {
	await tx.delete(entityTags).where(inArray(entityTags.entityId, entityIds));
	await tx.delete(reactions).where(inArray(reactions.entityId, entityIds));
}

/** Turn a refused delete into a form error. Anything else is unexpected, so it is rethrown. */
export function failDeletion(err: unknown) {
	if (err instanceof DeletionError) return fail(err.status, { error: err.message });
	throw err;
}
