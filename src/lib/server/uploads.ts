import { env } from '$env/dynamic/private';
import { sql } from 'drizzle-orm';
import { db } from '$server/db';
import { performerProfiles, personalProfiles, teams } from '$server/db/schema';
import { createSupabaseAdminClient } from '$server/supabase';

const BUCKET = 'user-media';

/** The storage path behind a public upload URL, or null for an image hosted anywhere else. */
export function getUploadPath(url: string | null | undefined): string | null {
	if (!url || !env.SUPABASE_URL) return null;
	const prefix = `${env.SUPABASE_URL.replace(/\/$/, '')}/storage/v1/object/public/${BUCKET}/`;
	if (!url.startsWith(prefix)) return null;
	const path = url.slice(prefix.length).split(/[?#]/)[0];
	// Upload paths are always "<user id>/<file>", so anything else is not one of ours.
	return /^[\w-]+\/[\w.-]+$/.test(path) ? path : null;
}

export async function downloadUpload(path: string): Promise<Buffer> {
	const { data, error } = await createSupabaseAdminClient().storage.from(BUCKET).download(path);
	if (error) throw error;
	return Buffer.from(await data.arrayBuffer());
}

/**
 * Remove images that a user uploaded and nothing uses any more. Call this after the rows that used
 * them are gone.
 *
 * `urls` are the images the deleted rows used, or 'all' to check everything the user uploaded. Only
 * files in the user's own folder are touched, because image URLs are editable and could point at
 * someone else's upload. A failure is logged and ignored, since the delete has already happened.
 */
export async function removeUnusedUploads(
	userId: string,
	urls: (string | null)[] | 'all'
): Promise<void> {
	try {
		const paths =
			urls === 'all'
				? await listUploads(userId)
				: urls.map(getUploadPath).filter((path) => path?.startsWith(`${userId}/`)).map(String);
		if (paths.length === 0) return;

		const inUse = await findTextUsingUploads(userId);
		const unused = paths.filter((path) => !inUse.some((text) => text.includes(path)));
		if (unused.length === 0) return;

		const { error } = await createSupabaseAdminClient().storage.from(BUCKET).remove(unused);
		if (error) throw error;
	} catch (err) {
		console.error('Failed to remove unused uploads:', err);
	}
}

async function listUploads(userId: string): Promise<string[]> {
	const pageSize = 1000;
	const bucket = createSupabaseAdminClient().storage.from(BUCKET);
	const paths: string[] = [];
	while (true) {
		const { data, error } = await bucket.list(userId, { limit: pageSize, offset: paths.length });
		if (error) throw error;
		paths.push(...data.map((file) => `${userId}/${file.name}`));
		if (data.length < pageSize) return paths;
	}
}

/** Every stored value that mentions the user's upload folder. */
async function findTextUsingUploads(userId: string): Promise<string[]> {
	const sources = [
		{ table: personalProfiles, column: personalProfiles.photoUrl },
		{ table: teams, column: teams.photoUrl },
		{ table: teams, column: teams.videoUrl },
		{ table: performerProfiles, column: performerProfiles.videoHighlights }
	];
	const results = await Promise.all(
		sources.map(({ table, column }) =>
			db
				.select({ text: sql<string>`${column}::text` })
				.from(table)
				.where(sql`position(${`${userId}/`} in ${column}::text) > 0`)
		)
	);
	return results.flat().map((row) => row.text);
}
