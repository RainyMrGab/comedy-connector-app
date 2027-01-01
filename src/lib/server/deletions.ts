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
	teams,
	users
} from '$server/db/schema';
import {
	captureTeam,
	getDeletionRecipients,
	getRecipient,
	sendDeletionEmails,
	type DeletedTeam,
	type OwnershipChange
} from '$server/deletion-emails';
import { deleteAuthUser } from '$server/supabase';
import { removeUnusedUploads } from '$server/uploads';
import { normalizeHighlights } from '$utils/highlights';
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm';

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

export async function getTeamDeletionSummary(teamId: string, userId: string) {
	const [members, coaches, tagCount, reactionCount, messageCount, recipients] = await Promise.all([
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
		),
		getDeletionRecipients(db, teamId, userId)
	]);

	const approvedMembers = members.filter((m) => m.approvalStatus === 'approved');
	return {
		members: approvedMembers.filter((m) => m.isCurrent).length,
		alumni: approvedMembers.filter((m) => !m.isCurrent).length,
		coaches: coaches.filter((c) => c.approvalStatus === 'approved').length,
		invitations: [...members, ...coaches].filter((r) => r.approvalStatus === 'pending').length,
		tags: tagCount,
		reactions: reactionCount,
		messages: messageCount,
		emails: recipients.length
	};
}

/** What happened after a delete that the user should hear about. */
export interface DeletionResult {
	/** People who should have been emailed but could not be. */
	emailFailures: number;
}

/**
 * Delete a team. Only its owner may do this. The remaining members are emailed a copy of its page.
 */
export async function deleteTeam(teamId: string, userId: string): Promise<DeletionResult> {
	const { copy, photoUrl } = await db.transaction(async (tx) => {
		const [team] = await tx.select().from(teams).where(eq(teams.id, teamId)).for('update');
		if (!team) throw new DeletionError(404, 'This team no longer exists.');
		if (team.createdByUserId !== userId) {
			throw new DeletionError(403, 'Only the team owner can delete this team.');
		}
		const copy = await captureTeam(tx, team, userId);
		await removeTeams(tx, [team.id]);
		return { copy, photoUrl: team.photoUrl };
	});

	// The emails attach the photo, so they go first.
	const emailFailures = await sendDeletionEmails([copy]);
	await removeUnusedUploads(userId, [photoUrl]);
	return { emailFailures };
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
	const imageUrls = await db.transaction(async (tx) => {
		const roleProfile = await findRoleProfile(tx, role, userId);
		if (!roleProfile) throw new DeletionError(404, `You don't have a ${role} profile to delete.`);

		await removeTagsAndReactions(tx, [roleProfile.id]);
		if (role === 'coach') {
			await tx.delete(coachProfiles).where(eq(coachProfiles.id, roleProfile.id));
			return [];
		}
		const [deleted] = await tx
			.delete(performerProfiles)
			.where(eq(performerProfiles.id, roleProfile.id))
			.returning({ highlights: performerProfiles.videoHighlights });
		return normalizeHighlights(deleted.highlights).map((highlight) => highlight.url);
	});
	await removeUnusedUploads(userId, imageUrls);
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

/** What deleting an account removes, and the teams that first need a new owner or a delete. */
export async function getAccountDeletionSummary(userId: string) {
	const [profile] = await db
		.select({ id: personalProfiles.id, name: personalProfiles.name })
		.from(personalProfiles)
		.where(eq(personalProfiles.userId, userId));
	const [performer, coach] = await Promise.all([
		findRoleProfile(db, 'performer', userId),
		findRoleProfile(db, 'coach', userId)
	]);
	const roleProfileIds = [performer?.id, coach?.id].filter((id) => id !== undefined);

	const owned = await db
		.select({ id: teams.id, name: teams.name })
		.from(teams)
		.where(eq(teams.createdByUserId, userId))
		.orderBy(asc(teams.name));
	const ownedTeams = await Promise.all(
		owned.map(async (team) => ({
			...team,
			candidates: await getOwnerCandidates(db, team.id, userId),
			emails: (await getDeletionRecipients(db, team.id, userId)).length
		}))
	);

	const [reactionsGiven, reactionsReceived, messagesSent, messagesReceived, memberOf, coachOf] =
		await Promise.all([
			db.$count(reactions, eq(reactions.userId, userId)),
			roleProfileIds.length ? db.$count(reactions, inArray(reactions.entityId, roleProfileIds)) : 0,
			db.$count(contactMessages, eq(contactMessages.senderUserId, userId)),
			profile ? db.$count(contactMessages, sentToProfile(profile.id)) : 0,
			profile ? getApprovedTeams(teamMembers, profile.id) : [],
			profile ? getApprovedTeams(teamCoaches, profile.id) : []
		]);

	// Their name stays on these, except any they own and choose to delete.
	const rosterTeams = [...new Map([...memberOf, ...coachOf].map((t) => [t.id, t])).values()];

	return {
		profileName: profile?.name ?? null,
		hasPerformerProfile: performer !== null,
		hasCoachProfile: coach !== null,
		reactionsGiven,
		reactionsReceived,
		messagesSent,
		messagesReceived,
		ownedTeams,
		rosterTeams
	};
}

function getApprovedTeams(roster: typeof teamMembers | typeof teamCoaches, profileId: string) {
	return db
		.select({ id: teams.id, name: teams.name })
		.from(roster)
		.innerJoin(teams, eq(roster.teamId, teams.id))
		.where(and(eq(roster.profileId, profileId), eq(roster.approvalStatus, 'approved')))
		.orderBy(asc(teams.name));
}

/** Current, approved members with an account, other than the departing owner. */
function getOwnerCandidates(conn: Tx | typeof db, teamId: string, departingUserId: string) {
	return conn
		.selectDistinct({
			profileId: personalProfiles.id,
			userId: personalProfiles.userId,
			name: personalProfiles.name
		})
		.from(teamMembers)
		.innerJoin(personalProfiles, eq(teamMembers.profileId, personalProfiles.id))
		.where(
			and(
				eq(teamMembers.teamId, teamId),
				eq(teamMembers.approvalStatus, 'approved'),
				eq(teamMembers.isCurrent, true),
				ne(personalProfiles.userId, departingUserId)
			)
		)
		.orderBy(asc(personalProfiles.name));
}

/** For each owned team id: the profile id of its new owner, or 'delete'. */
export type TeamChoices = Map<string, string>;

/**
 * Delete an account: its login, profiles, and everything attached to them.
 *
 * Every team the user owns must have a choice. If the choices no longer match the database, for
 * example because a chosen owner has left the team, nothing is deleted.
 */
export async function deleteAccount(userId: string, choices: TeamChoices): Promise<DeletionResult> {
	const { deletedTeams, ownershipChanges } = await db.transaction(async (tx) => {
		const [user] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
		if (!user) throw new DeletionError(404, 'This account no longer exists.');
		const [profile] = await tx
			.select()
			.from(personalProfiles)
			.where(eq(personalProfiles.userId, userId));

		const settled = await settleOwnedTeams(tx, userId, profile ?? null, choices);
		if (profile) await removeProfile(tx, userId, profile);
		await removeOpenInvitations(tx, [user.email, profile?.contactEmail]);
		await tx.delete(users).where(eq(users.id, userId));

		// Last, so that a failure here rolls everything back and leaves the account working.
		await deleteAuthUser(user.identityId);
		return settled;
	});
	// The emails attach team photos, so they go first.
	const emailFailures = await sendDeletionEmails(deletedTeams, ownershipChanges);
	await removeUnusedUploads(userId, 'all');
	return { emailFailures };
}

async function settleOwnedTeams(
	tx: Tx,
	userId: string,
	profile: { id: string; name: string } | null,
	choices: TeamChoices
): Promise<{ deletedTeams: DeletedTeam[]; ownershipChanges: OwnershipChange[] }> {
	const owned = await tx.select().from(teams).where(eq(teams.createdByUserId, userId)).for('update');
	if (owned.length !== choices.size || owned.some((team) => !choices.has(team.id))) {
		throw new DeletionError(409, 'Choose what happens to each team you own, then try again.');
	}

	const deletedTeams: DeletedTeam[] = [];
	const ownershipChanges: OwnershipChange[] = [];
	for (const team of owned) {
		const choice = choices.get(team.id);
		if (choice === 'delete') {
			deletedTeams.push(await captureTeam(tx, team, userId));
			continue;
		}

		const candidates = await getOwnerCandidates(tx, team.id, userId);
		const newOwner = candidates.find((c) => c.profileId === choice);
		if (!newOwner) {
			throw new DeletionError(
				409,
				`The person you chose for ${team.name} can no longer take it over. Choose again.`
			);
		}
		await tx
			.update(teams)
			.set({
				createdByUserId: newOwner.userId,
				primaryContactProfileId:
					profile && team.primaryContactProfileId === profile.id
						? newOwner.profileId
						: team.primaryContactProfileId,
				updatedAt: new Date()
			})
			.where(eq(teams.id, team.id));
		ownershipChanges.push({
			newOwner: await getRecipient(tx, newOwner.userId),
			teamName: team.name,
			teamSlug: team.slug,
			previousOwnerName: profile?.name ?? 'The previous owner'
		});
	}

	await removeTeams(
		tx,
		owned.filter((team) => choices.get(team.id) === 'delete').map((team) => team.id)
	);
	return { deletedTeams, ownershipChanges };
}

/** Clear everything that refers to a profile. The profile itself goes when its user is deleted. */
async function removeProfile(
	tx: Tx,
	userId: string,
	profile: { id: string; name: string }
): Promise<void> {
	// Teams keep the person's name as plain text. Roles they never accepted are removed.
	const kept = { profileId: null, inviteEmail: null, inviteToken: null, updatedAt: new Date() };
	for (const roster of [teamMembers, teamCoaches]) {
		await tx
			.delete(roster)
			.where(and(eq(roster.profileId, profile.id), ne(roster.approvalStatus, 'approved')));
	}
	await tx
		.update(teamMembers)
		.set({ ...kept, memberName: profile.name })
		.where(eq(teamMembers.profileId, profile.id));
	await tx
		.update(teamCoaches)
		.set({ ...kept, coachName: profile.name })
		.where(eq(teamCoaches.profileId, profile.id));

	for (const role of ['performer', 'coach'] as const) {
		const roleProfile = await findRoleProfile(tx, role, userId);
		if (roleProfile) await removeTagsAndReactions(tx, [roleProfile.id]);
	}
	await tx.delete(contactMessages).where(sentToProfile(profile.id));
}

/** Invitations sent to an address before it was linked to a profile. */
async function removeOpenInvitations(tx: Tx, emails: (string | null | undefined)[]): Promise<void> {
	// Invitation addresses are stored in lower case.
	const addresses = emails.filter((email) => !!email).map((email) => email!.toLowerCase());
	for (const roster of [teamMembers, teamCoaches]) {
		await tx
			.delete(roster)
			.where(and(isNull(roster.profileId), inArray(roster.inviteEmail, addresses)));
	}
}

function sentToProfile(profileId: string) {
	return and(
		eq(contactMessages.recipientType, 'personal_profile'),
		eq(contactMessages.recipientId, profileId)
	);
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

/** A warning for the user when some emails failed, or undefined when all were sent. */
export function emailWarning({ emailFailures }: DeletionResult): string | undefined {
	if (emailFailures === 0) return undefined;
	return `We couldn't email ${emailFailures} ${emailFailures === 1 ? 'person' : 'people'} about it, so you may want to tell them yourself.`;
}

/** Turn a refused delete into a form error. Anything else is unexpected, so it is rethrown. */
export function failDeletion(err: unknown) {
	if (err instanceof DeletionError) return fail(err.status, { error: err.message });
	throw err;
}
