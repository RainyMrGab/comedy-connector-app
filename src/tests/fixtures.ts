import { db } from '$server/db';
import { users, personalProfiles, teams, teamMembers } from '$server/db/schema';
import type { NewTeam, NewTeamMember } from '$server/db/schema';

/** Create a user, with a personal profile unless `profile: false`. `key` must be unique per test file. */
export async function createUser(key: string, { profile = true } = {}) {
	const [user] = await db
		.insert(users)
		.values({ identityId: `identity-${key}`, email: `${key}@test.local` })
		.returning();
	if (!profile) return { user, profile: null };

	const [personalProfile] = await db
		.insert(personalProfiles)
		.values({ userId: user.id, name: key, slug: key })
		.returning();
	return { user, profile: personalProfile };
}

export async function createTeam(slug: string, values: Partial<NewTeam> = {}) {
	const [team] = await db
		.insert(teams)
		.values({ name: slug, slug, status: 'active', ...values })
		.returning();
	return team;
}

export async function addMember(teamId: string, values: Partial<NewTeamMember> = {}) {
	const [member] = await db
		.insert(teamMembers)
		.values({ teamId, approvalStatus: 'approved', ...values })
		.returning();
	return member;
}
