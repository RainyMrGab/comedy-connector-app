import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { deleteTeam, emailWarning, failDeletion, getTeamDeletionSummary } from '$server/deletions';
import { getTeamBySlug } from '$server/teams';

export const load: PageServerLoad = async ({ params, locals, url }) => {
	if (!locals.user) redirect(302, `/login?returnTo=${encodeURIComponent(url.pathname)}`);
	const team = await getTeamBySlug(params.slug);
	if (!team) error(404, 'Team not found');
	if (team.createdByUserId !== locals.user.id) error(403, 'Only the team owner can delete this team');

	return {
		team: { name: team.name, slug: team.slug },
		summary: await getTeamDeletionSummary(team.id, locals.user.id)
	};
};

export const actions: Actions = {
	default: async ({ params, locals }) => {
		if (!locals.user) return fail(401, { error: 'Not authenticated' });
		const team = await getTeamBySlug(params.slug);
		if (!team) return fail(404, { error: 'This team no longer exists.' });

		try {
			const result = await deleteTeam(team.id, locals.user.id);
			return { message: `${team.name} was deleted.`, warning: emailWarning(result), redirectTo: '/teams' };
		} catch (err) {
			return failDeletion(err);
		}
	}
};
