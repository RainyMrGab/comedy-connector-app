import { db } from '$server/db';
import { coachProfiles, performerProfiles, personalProfiles, teamMembers, teams } from '$server/db/schema';
import { and, eq } from 'drizzle-orm';
import type { TagDomain } from '$lib/types/tags';

/** A team can be edited by its owner and by its approved members. */
export async function canEditTeam(
	team: { id: string; createdByUserId: string | null },
	userId: string
): Promise<boolean> {
	if (team.createdByUserId === userId) return true;

	const membership = await db
		.select({ id: teamMembers.id })
		.from(teamMembers)
		.innerJoin(personalProfiles, eq(teamMembers.profileId, personalProfiles.id))
		.where(
			and(
				eq(teamMembers.teamId, team.id),
				eq(teamMembers.approvalStatus, 'approved'),
				eq(personalProfiles.userId, userId)
			)
		)
		.limit(1);
	return membership.length > 0;
}

/** Whether a user can change the tags on a performer profile, coach profile or team. */
export async function canEditTaggedEntity(
	domain: TagDomain,
	entityId: string,
	user: { id: string; admin: boolean }
): Promise<boolean> {
	if (user.admin) return true;

	if (domain === 'team') {
		const [team] = await db
			.select({ id: teams.id, createdByUserId: teams.createdByUserId })
			.from(teams)
			.where(eq(teams.id, entityId))
			.limit(1);
		return team ? canEditTeam(team, user.id) : false;
	}

	const table = domain === 'performer' ? performerProfiles : coachProfiles;
	const [owner] = await db
		.select({ userId: personalProfiles.userId })
		.from(table)
		.innerJoin(personalProfiles, eq(table.profileId, personalProfiles.id))
		.where(eq(table.id, entityId))
		.limit(1);
	return owner?.userId === user.id;
}
