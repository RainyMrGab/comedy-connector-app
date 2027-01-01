import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '$server/db';
import { coachProfiles, performerProfiles, teamCoaches, teams, users, type Team } from '$server/db/schema';
import { addMember, createTeam, createUser } from '../../../tests/fixtures';
import { load as loadPerformer } from '../../performers/[slug]/+page.server';
import { load } from './+page.server';

let team: Team;

beforeEach(async () => {
	await db.delete(teams);
	await db.delete(users);
	team = await createTeam('the-team');
});

async function addPerson(key: string, role: 'member' | 'coach', has: 'performer' | 'coach' | 'neither', isCurrent = true) {
	const { profile } = await createUser(key);
	const profileId = profile!.id;
	if (has === 'performer') await db.insert(performerProfiles).values({ profileId });
	if (has === 'coach') await db.insert(coachProfiles).values({ profileId });
	if (role === 'member') await addMember(team.id, { profileId, isCurrent });
	else await db.insert(teamCoaches).values({ teamId: team.id, profileId, isCurrent, approvalStatus: 'approved' });
	return profileId;
}

async function roster() {
	const event = { params: { slug: team.slug }, locals: { user: null } };
	const data = await load(event as unknown as Parameters<typeof load>[0]);
	if (!data) throw new Error('No page data');
	const links = (rows: { name: string | null; profileUrl: string | null }[]) =>
		Object.fromEntries(rows.map((r) => [r.name, r.profileUrl]));
	return {
		members: links(data.currentMembers),
		alumni: links(data.alumniMembers),
		coaches: links(data.currentCoaches),
		previousCoaches: links(data.alumniCoaches)
	};
}

describe('team roster links', () => {
	it('links members to performer profiles and coaches to coach profiles', async () => {
		await addPerson('kermit', 'member', 'performer');
		await addPerson('fozzie', 'member', 'performer', false);
		await addPerson('statler', 'coach', 'coach');
		await addPerson('waldorf', 'coach', 'coach', false);

		expect(await roster()).toEqual({
			members: { kermit: '/performers/kermit' },
			alumni: { fozzie: '/performers/fozzie' },
			coaches: { statler: '/coaches/statler' },
			previousCoaches: { waldorf: '/coaches/waldorf' }
		});
	});

	it('shows only the name without the matching profile', async () => {
		await addPerson('gonzo', 'member', 'neither');
		await addPerson('statler', 'member', 'coach');
		await addPerson('kermit', 'coach', 'performer');

		expect(await roster()).toMatchObject({
			members: { gonzo: null, statler: null },
			coaches: { kermit: null }
		});
	});

	it('drops the link when the profile is deleted, and restores it if recreated', async () => {
		const profileId = await addPerson('kermit', 'member', 'performer');

		await db.delete(performerProfiles).where(eq(performerProfiles.profileId, profileId));
		expect((await roster()).members).toEqual({ kermit: null });

		await db.insert(performerProfiles).values({ profileId });
		expect((await roster()).members).toEqual({ kermit: '/performers/kermit' });
	});

	it('shows people listed by name only', async () => {
		await addMember(team.id, { memberName: 'Animal' });
		await db.insert(teamCoaches).values({ teamId: team.id, coachName: 'Rowlf', approvalStatus: 'approved' });

		expect(await roster()).toMatchObject({ members: { Animal: null }, coaches: { Rowlf: null } });
	});
});

describe('performer page', () => {
	const loadPage = (slug: string) =>
		loadPerformer({ params: { slug }, locals: { user: null } } as unknown as Parameters<typeof loadPerformer>[0]);

	it('loads for a performer', async () => {
		await addPerson('kermit', 'member', 'performer');
		await expect(loadPage('kermit')).resolves.toMatchObject({ profile: { slug: 'kermit' } });
	});

	it('returns 404 without a performer profile', async () => {
		await addPerson('gonzo', 'member', 'neither');
		await expect(loadPage('gonzo')).rejects.toMatchObject({ status: 404 });
	});
});
