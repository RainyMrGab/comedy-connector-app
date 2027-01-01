import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { deleteAccount, emailWarning, failDeletion, getAccountDeletionSummary } from '$server/deletions';

const TEAM_FIELD = 'team:';

export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user) redirect(302, `/login?returnTo=${encodeURIComponent(url.pathname)}`);
	return { email: locals.user.email, summary: await getAccountDeletionSummary(locals.user.id) };
};

export const actions: Actions = {
	default: async ({ request, locals }) => {
		if (!locals.user) return fail(401, { error: 'Not authenticated' });

		// One "team:<id>" field per owned team, holding the new owner's profile id or "delete".
		const choices = new Map<string, string>();
		for (const [name, value] of await request.formData()) {
			if (name.startsWith(TEAM_FIELD) && value) choices.set(name.slice(TEAM_FIELD.length), String(value));
		}

		let result;
		try {
			result = await deleteAccount(locals.user.id, choices);
		} catch (err) {
			return failDeletion(err);
		}

		// The login no longer exists, so this only clears the session cookies.
		try {
			await locals.supabase.auth.signOut({ scope: 'local' });
		} catch (err) {
			console.error('Failed to clear the session after an account delete:', err);
		}
		return { message: 'Your account was deleted.', warning: emailWarning(result), redirectTo: '/' };
	}
};
