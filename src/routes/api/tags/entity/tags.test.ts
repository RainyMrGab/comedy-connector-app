import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '$server/db';
import {
	coachProfiles,
	entityTags,
	performerProfiles,
	tags,
	teams,
	users,
	type User
} from '$server/db/schema';
import { addMember, createTeam, createUser } from '../../../../tests/fixtures';
import { POST } from './+server';
import { DELETE } from './[id]/+server';

const domains = ['performer', 'coach', 'team'] as const;
type Domain = (typeof domains)[number];

let entities: Record<Domain, string>;
let owner: User;
let member: User;
let pending: User;
let stranger: User;
let admin: User;

beforeEach(async () => {
	await db.delete(entityTags);
	await db.delete(tags);
	await db.delete(teams);
	await db.delete(users);

	const ownerRow = await createUser('owner');
	const memberRow = await createUser('member');
	const pendingRow = await createUser('pending');
	stranger = (await createUser('stranger')).user;
	owner = ownerRow.user;
	member = memberRow.user;
	pending = pendingRow.user;
	admin = { ...(await createUser('admin')).user, admin: true };

	const profileId = ownerRow.profile!.id;
	const [performer] = await db.insert(performerProfiles).values({ profileId }).returning();
	const [coach] = await db.insert(coachProfiles).values({ profileId }).returning();
	const team = await createTeam('the-team', { createdByUserId: owner.id });
	await addMember(team.id, { profileId: memberRow.profile!.id });
	await addMember(team.id, { profileId: pendingRow.profile!.id, approvalStatus: 'pending' });
	entities = { performer: performer.id, coach: coach.id, team: team.id };
});

/** Call a handler and return its HTTP status, whether it responds or throws an error. */
async function status(call: () => unknown): Promise<number> {
	try {
		return ((await call()) as Response).status;
	} catch (thrown) {
		return (thrown as { status: number }).status;
	}
}

function addTag(domain: Domain, user: User | null, entityId = entities[domain]) {
	const request = new Request('http://localhost/api/tags/entity', {
		method: 'POST',
		body: JSON.stringify({ tagName: 'long-form', domain, entityId })
	});
	return status(() => POST({ request, locals: { user } } as unknown as Parameters<typeof POST>[0]));
}

async function removeTag(domain: Domain, user: User | null) {
	const [tag] = await db.insert(tags).values({ name: 'existing', domain }).returning();
	const [row] = await db
		.insert(entityTags)
		.values({ tagId: tag.id, entityId: entities[domain], domain })
		.returning();
	return status(() =>
		DELETE({ params: { id: row.id }, locals: { user } } as unknown as Parameters<typeof DELETE>[0])
	);
}

describe.each(domains)('tags on a %s', (domain) => {
	it('lets the owner add and remove a tag', async () => {
		expect(await addTag(domain, owner)).toBe(200);
		expect(await db.select().from(entityTags)).toHaveLength(1);
		expect(await removeTag(domain, owner)).toBe(200);
		expect(await db.select().from(entityTags)).toHaveLength(1);
	});

	it('lets an admin add and remove a tag', async () => {
		expect(await addTag(domain, admin)).toBe(200);
		expect(await removeTag(domain, admin)).toBe(200);
	});

	it('refuses anyone else, without creating a tag suggestion', async () => {
		expect(await addTag(domain, stranger)).toBe(403);
		expect(await db.select().from(tags)).toHaveLength(0);
		expect(await removeTag(domain, stranger)).toBe(403);
		expect(await db.select().from(entityTags)).toHaveLength(1);
	});

	it('refuses signed-out visitors', async () => {
		expect(await addTag(domain, null)).toBe(401);
		expect(await removeTag(domain, null)).toBe(401);
	});

	it('refuses an entity that does not exist', async () => {
		expect(await addTag(domain, owner, crypto.randomUUID())).toBe(403);
	});
});

describe('tags on a team', () => {
	it('lets approved members change tags, but not pending ones', async () => {
		expect(await addTag('team', member)).toBe(200);
		expect(await addTag('team', pending)).toBe(403);
	});
});

it('refuses an id that belongs to a different kind of entity', async () => {
	expect(await addTag('performer', owner, entities.team)).toBe(403);
});
