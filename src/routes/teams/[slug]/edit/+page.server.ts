import { redirect, fail, error } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { env } from '$env/dynamic/private';
import { db } from '$server/db';
import { teams, teamMembers, teamCoaches, tags, entityTags, personalProfiles } from '$server/db/schema';
import { eq, and } from 'drizzle-orm';
import { getTeamBySlug, getTeamMembers, getOrCreateStubTeam, resolveTeamSlug } from '$server/teams';
import { getProfileByUserId, findProfileIdByEmail, getUserByProfileId } from '$server/profiles';
import { sendTeamInvite, sendTeamRoleAddedNotification } from '$server/email';
import { canEditTeam } from '$server/permissions';
import { getNotificationPreferences } from '$server/notifications';
import { teamSchema } from '$utils/validation';

const NOT_A_MEMBER = 'You must be a team member to edit this team';

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function getInviterName(userId: string): Promise<string> {
	const profile = await getProfileByUserId(userId);
	return profile?.name ?? 'A Comedy Connector user';
}

async function sendInviteEmail(params: {
	to: string;
	inviteeName: string;
	teamName: string;
	role: 'performer' | 'coach';
	inviterName: string;
	inviteToken: string;
}): Promise<string> {
	const siteUrl = env.PUBLIC_SITE_URL ?? 'https://pgh.comedyconnector.app';
	await sendTeamInvite({ ...params, siteUrl });
	return `Invitation sent to ${params.to}.`;
}

// Notifies an existing app user that they were added to a team and need to approve it.
// Best-effort: a failure here must not block the add itself, since that action already
// succeeded (the pending row is created either way).
async function notifyExistingUserAdded(params: {
	profileId: string;
	teamName: string;
	role: 'performer' | 'coach';
	inviterName: string;
}): Promise<void> {
	try {
		const target = await getUserByProfileId(params.profileId);
		if (!target) return;

		const prefKey = params.role === 'coach' ? 'emailOnCoachAdded' : 'emailOnMemberAdded';
		const preferences = getNotificationPreferences(target.user);
		if (!preferences[prefKey]) return;

		const siteUrl = env.PUBLIC_SITE_URL ?? 'https://pgh.comedyconnector.app';
		await sendTeamRoleAddedNotification({
			to: target.contactEmail ?? target.user.email,
			name: target.name,
			inviterName: params.inviterName,
			teamName: params.teamName,
			role: params.role,
			siteUrl
		});
	} catch (err) {
		console.error('Failed to send team-role-added notification:', err);
	}
}

export const load: PageServerLoad = async ({ params, locals, url }) => {
	if (!locals.user) redirect(302, `/login?returnTo=${encodeURIComponent(url.pathname)}`);
	const team = await getTeamBySlug(params.slug);
	if (!team) error(404, 'Team not found');

	// Must be creator or an approved member
	const userProfile = await getProfileByUserId(locals.user.id);
	if (!(await canEditTeam(team, locals.user.id))) error(403, NOT_A_MEMBER);

	const [members, coaches, teamTags] = await Promise.all([
		getTeamMembers(team.id),
		db
			.select({
				id: teamCoaches.id,
				profileId: teamCoaches.profileId,
				coachName: teamCoaches.coachName,
				name: personalProfiles.name,
				slug: personalProfiles.slug,
				isCurrent: teamCoaches.isCurrent,
				approvalStatus: teamCoaches.approvalStatus
			})
			.from(teamCoaches)
			.leftJoin(personalProfiles, eq(teamCoaches.profileId, personalProfiles.id))
			.where(eq(teamCoaches.teamId, team.id)),
		db
			.select({ id: entityTags.id, tagId: entityTags.tagId, name: tags.name, status: tags.status })
			.from(entityTags)
			.innerJoin(tags, eq(entityTags.tagId, tags.id))
			.where(and(eq(entityTags.entityId, team.id), eq(entityTags.domain, 'team')))
	]);

	return { team, members, coaches, userProfile, teamTags };
};

export const actions: Actions = {
	// Update team details
	updateTeam: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: 'Not authenticated' });
		const team = await getTeamBySlug(params.slug);
		if (!team) return fail(404, { error: 'Not found' });
		if (!(await canEditTeam(team, locals.user.id))) return fail(403, { error: NOT_A_MEMBER });

		const formData = await request.formData();
		const raw = {
			name: String(formData.get('name') ?? team.name),
			description: String(formData.get('description') ?? ''),
			photoUrl: String(formData.get('photoUrl') ?? ''),
			videoUrl: String(formData.get('videoUrl') ?? ''),
			form: String(formData.get('form') ?? ''),
			isPracticeGroup: formData.get('isPracticeGroup') === 'true',
			openToNewMembers: formData.get('openToNewMembers') === 'true',
			openToBookOpeners: formData.get('openToBookOpeners') === 'true',
			seekingCoach: formData.get('seekingCoach') === 'true',
			lookingFor: String(formData.get('lookingFor') ?? '')
		};

		const result = teamSchema.safeParse(raw);
		if (!result.success) return fail(400, { errors: result.error.flatten().fieldErrors });

		// Regenerate slug if name changed (resolveTeamSlug skips the current team for uniqueness)
		const newSlug =
			result.data.name !== team.name
				? await resolveTeamSlug(result.data.name, team.id)
				: team.slug;

		await db
			.update(teams)
			.set({ ...result.data, slug: newSlug, updatedAt: new Date() })
			.where(eq(teams.id, team.id));

		redirect(302, `/teams/${newSlug}`);
	},

	// Add a member (by profileId or name)
	addMember: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: 'Not authenticated' });
		const team = await getTeamBySlug(params.slug);
		if (!team) return fail(404, { error: 'Not found' });
		if (!(await canEditTeam(team, locals.user.id))) return fail(403, { error: NOT_A_MEMBER });

		const formData = await request.formData();
		const memberName = formData.get('memberName')?.toString() || null;
		// If memberName is provided, treat as name-only (ignore profileId to prevent stale state from overriding intent)
		const profileId = memberName ? null : (formData.get('profileId')?.toString() || null);
		const isCurrent = formData.get('isCurrent') !== 'false';

		if (!profileId && !memberName) {
			return fail(400, { error: 'Provide a performer or a name' });
		}

		// If adding a named team (not an app user), check for stub team
		const teamName = formData.get('teamName')?.toString();
		if (teamName) {
			await getOrCreateStubTeam(teamName);
		}

		// Approval: if the performer is an app user, set to pending (they must approve)
		// If it's just a name (no profileId), auto-approve
		const approvalStatus = profileId ? 'pending' : 'approved';

		await db.insert(teamMembers).values({
			teamId: team.id,
			profileId: profileId ?? undefined,
			memberName: memberName ?? undefined,
			isCurrent,
			approvalStatus
		});

		if (profileId) {
			await notifyExistingUserAdded({
				profileId,
				teamName: team.name,
				role: 'performer',
				inviterName: await getInviterName(locals.user.id)
			});
		}

		return { success: true };
	},

	inviteMember: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: 'Not authenticated' });
		const team = await getTeamBySlug(params.slug);
		if (!team) return fail(404, { error: 'Not found' });
		if (!(await canEditTeam(team, locals.user.id))) return fail(403, { error: NOT_A_MEMBER });

		const formData = await request.formData();
		const inviteName = String(formData.get('inviteName') ?? '').trim();
		const inviteEmail = String(formData.get('inviteEmail') ?? '').trim().toLowerCase();
		if (inviteName.length < 2) return fail(400, { error: 'Name must be at least 2 characters' });
		if (!emailPattern.test(inviteEmail)) return fail(400, { error: 'Enter a valid email address' });

		const inviteToken = crypto.randomUUID();
		const profileId = await findProfileIdByEmail(inviteEmail);
		await db.insert(teamMembers).values({
			teamId: team.id,
			profileId: profileId ?? undefined,
			memberName: inviteName,
			inviteEmail,
			inviteToken,
			isCurrent: true,
			approvalStatus: 'pending'
		});

		const message = await sendInviteEmail({
			to: inviteEmail,
			inviteeName: inviteName,
			teamName: team.name,
			role: 'performer',
			inviterName: await getInviterName(locals.user.id),
			inviteToken
		});
		return { success: true, message };
	},

	// Remove a member
	removeMember: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: 'Not authenticated' });
		const team = await getTeamBySlug(params.slug);
		if (!team) return fail(404, { error: 'Not found' });
		if (!(await canEditTeam(team, locals.user.id))) return fail(403, { error: NOT_A_MEMBER });

		const formData = await request.formData();
		const memberId = formData.get('memberId')?.toString();
		if (!memberId) return fail(400, { error: 'Missing memberId' });

		await db.delete(teamMembers).where(and(eq(teamMembers.id, memberId), eq(teamMembers.teamId, team.id)));
		return { success: true };
	},

	// Add a coach
	addCoach: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: 'Not authenticated' });
		const team = await getTeamBySlug(params.slug);
		if (!team) return fail(404, { error: 'Not found' });
		if (!(await canEditTeam(team, locals.user.id))) return fail(403, { error: NOT_A_MEMBER });

		const formData = await request.formData();
		const coachName = formData.get('coachName')?.toString() || null;
		// If coachName is provided, treat as name-only (ignore profileId)
		const profileId = coachName ? null : (formData.get('profileId')?.toString() || null);
		const isCurrent = formData.get('isCurrent') !== 'false';

		if (!profileId && !coachName) return fail(400, { error: 'Provide a coach or a name' });

		const approvalStatus = profileId ? 'pending' : 'approved';
		await db.insert(teamCoaches).values({
			teamId: team.id,
			profileId: profileId ?? undefined,
			coachName: coachName ?? undefined,
			isCurrent,
			approvalStatus
		});

		if (profileId) {
			await notifyExistingUserAdded({
				profileId,
				teamName: team.name,
				role: 'coach',
				inviterName: await getInviterName(locals.user.id)
			});
		}

		return { success: true };
	},

	inviteCoach: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: 'Not authenticated' });
		const team = await getTeamBySlug(params.slug);
		if (!team) return fail(404, { error: 'Not found' });
		if (!(await canEditTeam(team, locals.user.id))) return fail(403, { error: NOT_A_MEMBER });

		const formData = await request.formData();
		const inviteName = String(formData.get('inviteName') ?? '').trim();
		const inviteEmail = String(formData.get('inviteEmail') ?? '').trim().toLowerCase();
		if (inviteName.length < 2) return fail(400, { error: 'Name must be at least 2 characters' });
		if (!emailPattern.test(inviteEmail)) return fail(400, { error: 'Enter a valid email address' });

		const inviteToken = crypto.randomUUID();
		const profileId = await findProfileIdByEmail(inviteEmail);
		await db.insert(teamCoaches).values({
			teamId: team.id,
			profileId: profileId ?? undefined,
			coachName: inviteName,
			inviteEmail,
			inviteToken,
			isCurrent: true,
			approvalStatus: 'pending'
		});

		const message = await sendInviteEmail({
			to: inviteEmail,
			inviteeName: inviteName,
			teamName: team.name,
			role: 'coach',
			inviterName: await getInviterName(locals.user.id),
			inviteToken
		});
		return { success: true, message };
	},

	// Toggle isCurrent for a member
	setMemberStatus: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: 'Not authenticated' });
		const team = await getTeamBySlug(params.slug);
		if (!team) return fail(404, { error: 'Not found' });
		if (!(await canEditTeam(team, locals.user.id))) return fail(403, { error: NOT_A_MEMBER });

		const formData = await request.formData();
		const memberId = formData.get('memberId')?.toString();
		const isCurrent = formData.get('isCurrent') === 'true';
		if (!memberId) return fail(400, { error: 'Missing memberId' });

		await db
			.update(teamMembers)
			.set({ isCurrent, updatedAt: new Date() })
			.where(and(eq(teamMembers.id, memberId), eq(teamMembers.teamId, team.id)));
		return { success: true };
	},

	// Toggle isCurrent for a coach
	setCoachStatus: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: 'Not authenticated' });
		const team = await getTeamBySlug(params.slug);
		if (!team) return fail(404, { error: 'Not found' });
		if (!(await canEditTeam(team, locals.user.id))) return fail(403, { error: NOT_A_MEMBER });

		const formData = await request.formData();
		const coachId = formData.get('coachId')?.toString();
		const isCurrent = formData.get('isCurrent') === 'true';
		if (!coachId) return fail(400, { error: 'Missing coachId' });

		await db
			.update(teamCoaches)
			.set({ isCurrent, updatedAt: new Date() })
			.where(and(eq(teamCoaches.id, coachId), eq(teamCoaches.teamId, team.id)));
		return { success: true };
	},

	// Remove a coach
	removeCoach: async ({ request, params, locals }) => {
		if (!locals.user) return fail(401, { error: 'Not authenticated' });
		const team = await getTeamBySlug(params.slug);
		if (!team) return fail(404, { error: 'Not found' });
		if (!(await canEditTeam(team, locals.user.id))) return fail(403, { error: NOT_A_MEMBER });

		const formData = await request.formData();
		const coachId = formData.get('coachId')?.toString();
		if (!coachId) return fail(400, { error: 'Missing coachId' });

		await db.delete(teamCoaches).where(and(eq(teamCoaches.id, coachId), eq(teamCoaches.teamId, team.id)));
		return { success: true };
	}
};
