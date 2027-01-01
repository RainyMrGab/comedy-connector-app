/**
 * Emails that follow a delete: new owners are told about their team, and the remaining members of
 * a deleted team get a copy of its page.
 *
 * Content is captured before the delete and sent after it commits. Sending is best effort, because
 * the delete has already happened by then.
 */
import { db } from '$server/db';
import {
	entityTags,
	personalProfiles,
	tags,
	teamCoaches,
	teamMembers,
	users,
	type Team
} from '$server/db/schema';
import { and, asc, eq, ne } from 'drizzle-orm';
import { cityConfig } from '$config/city';
import { sendTeamDeletedCopy, sendTeamOwnershipNotice } from '$server/email';
import { getTeamCoaches, getTeamMembers } from '$server/teams';
import { downloadUpload, getUploadPath } from '$server/uploads';
import { formatDateRange } from '$utils/dates';
import type { TeamProfileCopy } from './email-templates/team-deleted';

type Conn = Pick<typeof db, 'select'>;

export interface Recipient {
	userId: string;
	to: string;
	name: string;
}

export interface DeletedTeam {
	copy: TeamProfileCopy;
	/** Storage path of an uploaded photo, which is attached because its file may be removed. */
	photoPath: string | null;
	recipients: Recipient[];
}

export interface OwnershipChange {
	newOwner: Recipient;
	teamName: string;
	teamSlug: string;
	previousOwnerName: string;
}

/** Current, approved members and coaches with an account, other than the person deleting. */
export async function getDeletionRecipients(
	conn: Conn,
	teamId: string,
	departingUserId: string
): Promise<Recipient[]> {
	const recipients = new Map<string, Recipient>();
	for (const roster of [teamMembers, teamCoaches]) {
		const rows = await conn
			.select({
				userId: users.id,
				email: users.email,
				contactEmail: personalProfiles.contactEmail,
				name: personalProfiles.name
			})
			.from(roster)
			.innerJoin(personalProfiles, eq(roster.profileId, personalProfiles.id))
			.innerJoin(users, eq(personalProfiles.userId, users.id))
			.where(
				and(
					eq(roster.teamId, teamId),
					eq(roster.approvalStatus, 'approved'),
					eq(roster.isCurrent, true),
					ne(users.id, departingUserId)
				)
			);
		for (const { userId, email, contactEmail, name } of rows) {
			recipients.set(userId, { userId, to: contactEmail || email, name });
		}
	}
	return [...recipients.values()];
}

export async function getRecipient(conn: Conn, userId: string): Promise<Recipient> {
	const [row] = await conn
		.select({ email: users.email, contactEmail: personalProfiles.contactEmail, name: personalProfiles.name })
		.from(users)
		.innerJoin(personalProfiles, eq(personalProfiles.userId, users.id))
		.where(eq(users.id, userId));
	return { userId, to: row.contactEmail || row.email, name: row.name };
}

/** Record what a team's page shows, and who should get a copy, before the team is deleted. */
export async function captureTeam(conn: Conn, team: Team, departingUserId: string): Promise<DeletedTeam> {
	const isApproved = (row: { approvalStatus: string }) => row.approvalStatus === 'approved';
	const members = (await getTeamMembers(team.id, conn)).filter(isApproved);
	const coaches = (await getTeamCoaches(team.id, conn)).filter(isApproved);
	const teamTags = await conn
		.select({ name: tags.name })
		.from(entityTags)
		.innerJoin(tags, eq(entityTags.tagId, tags.id))
		.where(and(eq(entityTags.entityId, team.id), eq(tags.status, 'approved')))
		.orderBy(asc(tags.name));
	const [contact] = team.primaryContactProfileId
		? await conn
				.select({ name: personalProfiles.name })
				.from(personalProfiles)
				.where(eq(personalProfiles.id, team.primaryContactProfileId))
		: [];

	const photoPath = getUploadPath(team.photoUrl);
	return {
		copy: {
			name: team.name,
			flags: [
				team.isPracticeGroup && 'Practice group',
				team.openToNewMembers && 'Open to new members',
				team.openToBookOpeners && 'Available to book as opener',
				team.seekingCoach && 'Seeking a coach'
			].filter((flag) => flag !== false),
			tags: teamTags.map((tag) => tag.name),
			description: team.description,
			form: team.form,
			lookingFor: team.lookingFor,
			videoUrl: team.videoUrl,
			photoUrl: photoPath ? null : team.photoUrl,
			primaryContactName: contact?.name ?? null,
			members: members.filter((m) => m.isCurrent).map(describePerson),
			alumni: members.filter((m) => !m.isCurrent).map(describePerson),
			coaches: coaches.filter((c) => c.isCurrent).map(describePerson),
			previousCoaches: coaches.filter((c) => !c.isCurrent).map(describePerson)
		},
		photoPath,
		recipients: await getDeletionRecipients(conn, team.id, departingUserId)
	};
}

function describePerson(person: Awaited<ReturnType<typeof getTeamMembers>>[number] | Awaited<ReturnType<typeof getTeamCoaches>>[number]): string {
	const name = person.name ?? 'Unknown';
	const dates = formatDateRange(
		person.startYear,
		person.startMonth,
		person.endYear,
		person.endMonth,
		person.isCurrent
	);
	return dates ? `${name} (${dates})` : name;
}

/** Send the emails for a finished delete. Returns how many people could not be reached. */
export async function sendDeletionEmails(
	deletedTeams: DeletedTeam[],
	ownershipChanges: OwnershipChange[] = []
): Promise<number> {
	const siteUrl = cityConfig.siteUrl;
	let failures = 0;
	// One at a time, to stay under the email provider's rate limit.
	const attempt = async (send: () => Promise<void>) => {
		try {
			await send();
		} catch (err) {
			failures++;
			console.error('Failed to send an email about a delete:', err);
		}
	};

	for (const { newOwner, teamName, teamSlug, previousOwnerName } of ownershipChanges) {
		await attempt(() =>
			sendTeamOwnershipNotice({
				to: newOwner.to,
				name: newOwner.name,
				teamName,
				previousOwnerName,
				teamUrl: `${siteUrl}/teams/${teamSlug}`,
				siteUrl
			})
		);
	}

	for (const { copy, photoPath, recipients } of deletedTeams) {
		if (recipients.length === 0) continue;
		const photo = photoPath ? await loadPhoto(photoPath) : null;
		for (const { to, name } of recipients) {
			await attempt(() => sendTeamDeletedCopy({ to, name, team: copy, photo, siteUrl }));
		}
	}
	return failures;
}

async function loadPhoto(path: string) {
	try {
		return { filename: `team-photo.${path.split('.').pop()}`, content: await downloadUpload(path) };
	} catch (err) {
		console.error('Failed to attach the photo of a deleted team:', err);
		return null;
	}
}
