import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { db } from '$server/db';
import { entityTags } from '$server/db/schema';
import { canEditTaggedEntity } from '$server/permissions';
import { eq } from 'drizzle-orm';

export const DELETE: RequestHandler = async ({ params, locals }) => {
	if (!locals.user) error(401, 'Unauthorized');

	const [tag] = await db.select().from(entityTags).where(eq(entityTags.id, params.id)).limit(1);
	if (!tag) error(404, 'Not found');

	if (!(await canEditTaggedEntity(tag.domain, tag.entityId, locals.user))) error(403, 'Forbidden');

	await db.delete(entityTags).where(eq(entityTags.id, params.id));
	return json({ success: true });
};
