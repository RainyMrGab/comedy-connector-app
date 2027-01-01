import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '$server/db';
import { performerProfiles, personalProfiles, teams, users, type User } from '$server/db/schema';
import { addMember, createTeam, createUser } from '../../tests/fixtures';
import { deleteAccount, deleteRoleProfile, deleteTeam } from './deletions';
import { getUploadPath } from './uploads';

vi.mock('$env/dynamic/private', () => ({ env: { SUPABASE_URL: 'https://project.supabase.co' } }));

/** An in-memory stand-in for the storage bucket. */
const files = new Set<string>();
const remove = vi.fn();
vi.mock('$server/supabase', () => ({
	deleteAuthUser: vi.fn(),
	createSupabaseAdminClient: () => ({
		storage: {
			from: () => ({
				list: async (folder: string) => ({
					data: [...files].filter((f) => f.startsWith(`${folder}/`)).map((f) => ({ name: f.split('/')[1] })),
					error: null
				}),
				download: async () => ({ data: new Blob(['image']), error: null }),
				remove
			})
		}
	})
}));

const BASE = 'https://project.supabase.co/storage/v1/object/public/user-media';
let owner: User;
let ownerProfileId: string;
let other: User;
let otherProfileId: string;

/** Store a file for a user and return its public URL. */
function upload(user: User, name: string): string {
	files.add(`${user.id}/${name}`);
	return `${BASE}/${user.id}/${name}`;
}
const names = () => [...files].map((f) => f.split('/')[1]).sort();

beforeEach(async () => {
	files.clear();
	remove.mockReset().mockImplementation(async (paths: string[]) => {
		paths.forEach((path) => files.delete(path));
		return { error: null };
	});
	await db.delete(teams);
	await db.delete(users);
	const ownerRow = await createUser('owner');
	const otherRow = await createUser('other');
	[owner, ownerProfileId] = [ownerRow.user, ownerRow.profile!.id];
	[other, otherProfileId] = [otherRow.user, otherRow.profile!.id];
});

describe('getUploadPath', () => {
	it('recognizes only files in our own bucket', () => {
		expect(getUploadPath(`${BASE}/abc-123/1.jpg`)).toBe('abc-123/1.jpg');
		expect(getUploadPath(`${BASE}/abc-123/1.jpg?v=2`)).toBe('abc-123/1.jpg');
		for (const url of [null, '', 'https://example.com/a/1.jpg', `${BASE}/a/../b/1.jpg`, `${BASE}/a`, `https://evil.test/${BASE}/a/1.jpg`]) {
			expect(getUploadPath(url)).toBeNull();
		}
	});
});

describe('removing images after a delete', () => {
	it('removes a deleted team photo, but not other uploads', async () => {
		const team = await createTeam('t', { createdByUserId: owner.id, photoUrl: upload(owner, 'team.jpg') });
		upload(owner, 'unrelated.jpg');
		await deleteTeam(team.id, owner.id);
		expect(names()).toEqual(['unrelated.jpg']);
	});

	it('keeps a photo that is still used elsewhere', async () => {
		const photoUrl = upload(owner, 'shared.jpg');
		const team = await createTeam('t', { createdByUserId: owner.id, photoUrl });
		await db.update(personalProfiles).set({ photoUrl }).where(eq(personalProfiles.id, ownerProfileId));
		await deleteTeam(team.id, owner.id);
		expect(names()).toEqual(['shared.jpg']);
	});

	it("never removes someone else's upload, even if a team points at it", async () => {
		const team = await createTeam('t', { createdByUserId: owner.id, photoUrl: upload(other, 'theirs.jpg') });
		await deleteTeam(team.id, owner.id);
		expect(names()).toEqual(['theirs.jpg']);
		expect(remove).not.toHaveBeenCalled();
	});

	it('removes images from a deleted performer profile', async () => {
		await db.insert(performerProfiles).values({
			profileId: ownerProfileId,
			videoHighlights: [
				{ type: 'image', url: upload(owner, 'highlight.jpg') },
				{ type: 'link', url: 'https://youtu.be/abc' }
			]
		});
		await deleteRoleProfile('performer', owner.id);
		expect(names()).toEqual([]);
	});

	it('removes everything an account uploaded, except what other people still use', async () => {
		const team = await createTeam('t', { createdByUserId: owner.id, photoUrl: upload(owner, 'team.jpg') });
		await addMember(team.id, { profileId: otherProfileId });
		await db.insert(performerProfiles).values({
			profileId: otherProfileId,
			videoHighlights: [{ type: 'link', url: upload(owner, 'borrowed.jpg') }]
		});
		upload(owner, 'avatar.jpg');
		upload(owner, 'replaced-long-ago.jpg');
		upload(other, 'theirs.jpg');

		await deleteAccount(owner.id, new Map([[team.id, otherProfileId]]));

		expect(names()).toEqual(['borrowed.jpg', 'team.jpg', 'theirs.jpg']);
	});

	it('does not fail the delete when storage is unavailable', async () => {
		vi.spyOn(console, 'error').mockImplementationOnce(() => {});
		remove.mockResolvedValue({ error: new Error('storage is down') });
		const team = await createTeam('t', { createdByUserId: owner.id, photoUrl: upload(owner, 'team.jpg') });
		await expect(deleteTeam(team.id, owner.id)).resolves.toEqual({ emailFailures: 0 });
		expect(await db.select().from(teams)).toHaveLength(0);
	});
});
