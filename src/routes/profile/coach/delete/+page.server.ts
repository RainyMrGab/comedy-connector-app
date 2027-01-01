import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { deleteRoleProfile, failDeletion, getRoleProfileDeletionSummary } from '$server/deletions';

export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user) redirect(302, `/login?returnTo=${encodeURIComponent(url.pathname)}`);
	const summary = await getRoleProfileDeletionSummary('coach', locals.user.id);
	if (!summary) redirect(302, '/profile');
	return { summary };
};

export const actions: Actions = {
	default: async ({ locals }) => {
		if (!locals.user) return fail(401, { error: 'Not authenticated' });
		try {
			await deleteRoleProfile('coach', locals.user.id);
		} catch (err) {
			return failDeletion(err);
		}
		return { message: 'Your coach profile was deleted.', redirectTo: '/profile' };
	}
};
