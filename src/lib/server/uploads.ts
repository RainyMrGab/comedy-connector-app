import { env } from '$env/dynamic/private';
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
