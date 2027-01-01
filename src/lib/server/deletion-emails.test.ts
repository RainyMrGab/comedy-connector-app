import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '$server/db';
import { entityTags, personalProfiles, tags, teamCoaches, teams, users } from '$server/db/schema';
import { emailService, type EmailOptions } from '$lib/services/email';
import { addMember, createTeam, createUser } from '../../tests/fixtures';
import { deleteAccount, deleteTeam, emailWarning } from './deletions';
import { downloadUpload, removeUnusedUploads } from './uploads';

vi.mock('$server/supabase', () => ({ deleteAuthUser: vi.fn() }));
vi.mock('$server/uploads', () => ({
	getUploadPath: (url: string | null) => (url?.startsWith('https://uploads/') ? url.slice(16) : null),
	downloadUpload: vi.fn(async () => Buffer.from('image')),
	removeUnusedUploads: vi.fn()
}));

const send = vi.mocked(emailService.send);
const sent = () => send.mock.calls.map(([options]) => options as EmailOptions & { to: string });

/** The lines under a heading, sorted because people added in the same instant have no set order. */
const listed = (text: string, heading: string) =>
	text.split(`\n\n${heading}:\n`)[1].split('\n\n')[0].split('\n').sort();

beforeEach(async () => {
	vi.mocked(downloadUpload).mockClear();
	vi.mocked(removeUnusedUploads).mockClear();
	send.mockReset().mockResolvedValue({ success: true });
	await db.delete(entityTags);
	await db.delete(tags);
	await db.delete(teams);
	await db.delete(users);
});

async function setup() {
	const owner = await createUser('owner');
	const member = await createUser('member');
	const coach = await createUser('coach');
	const alum = await createUser('alum');
	const invited = await createUser('invited');
	const team = await createTeam('the-team', {
		name: 'Yes & <Co>',
		createdByUserId: owner.user.id,
		primaryContactProfileId: owner.profile!.id,
		description: 'We make things up.\nEvery time.',
		form: 'Harold',
		lookingFor: 'two strong character improvisers',
		videoUrl: 'https://youtu.be/abc',
		photoUrl: 'https://uploads/owner/photo.png',
		openToNewMembers: true,
		seekingCoach: true
	});
	await addMember(team.id, { profileId: owner.profile!.id, startYear: 2020, startMonth: 3 });
	await addMember(team.id, { profileId: member.profile!.id });
	await addMember(team.id, { profileId: alum.profile!.id, isCurrent: false, startYear: 2018, endYear: 2019 });
	await addMember(team.id, { profileId: invited.profile!.id, approvalStatus: 'pending' });
	await addMember(team.id, { memberName: 'Name Only' });
	await addMember(team.id, { memberName: 'Secret Invitee', inviteEmail: 'secret@test.local', approvalStatus: 'pending' });
	await db.insert(teamCoaches).values({ teamId: team.id, profileId: coach.profile!.id, approvalStatus: 'approved' });
	// Someone who both performs and coaches should still get one email.
	await db.insert(teamCoaches).values({ teamId: team.id, profileId: member.profile!.id, approvalStatus: 'approved' });
	for (const [name, status] of [['indie', 'approved'], ['unreviewed', 'pending']] as const) {
		const [tag] = await db.insert(tags).values({ name, domain: 'team', status }).returning();
		await db.insert(entityTags).values({ tagId: tag.id, entityId: team.id, domain: 'team' });
	}
	return { owner, member, coach, team };
}

describe('copy of a deleted team', () => {
	it('goes separately to each current member and coach with an account, except the owner', async () => {
		const { owner, member, team } = await setup();
		await db.update(personalProfiles).set({ contactEmail: 'preferred@test.local' }).where(eq(personalProfiles.id, member.profile!.id));

		await deleteTeam(team.id, owner.user.id);

		expect(sent().map((m) => m.to).sort()).toEqual(['coach@test.local', 'preferred@test.local']);
	});

	it('holds everything the public page showed, and nothing it did not', async () => {
		const { owner, team } = await setup();
		await deleteTeam(team.id, owner.user.id);

		const [{ subject, text, html, attachments }] = sent();
		expect(subject).toBe('Yes & <Co> was deleted from Comedy Connector');
		for (const expected of [
			'We make things up.\nEvery time.',
			'Harold',
			'- Open to new members\n- Seeking a coach',
			'Tags:\n- indie',
			'two strong character improvisers',
			'https://youtu.be/abc',
			'Primary contact:\nowner',
			'Alumni:\n- alum (2018 – 2019)'
		]) {
			expect(text).toContain(expected);
		}
		expect(listed(text, 'Members')).toEqual(['- Name Only', '- member', '- owner (March 2020 – Present)']);
		expect(listed(text, 'Coaches')).toEqual(['- coach', '- member']);
		for (const body of [text, html]) {
			for (const hidden of ['@test.local', 'Secret Invitee', 'invited', 'unreviewed', 'Practice group', 'Previous coaches']) {
				expect(body).not.toContain(hidden);
			}
		}
		expect(html).toContain('Yes &amp; &lt;Co&gt;');
		expect(html).not.toContain('<Co>');
		expect(attachments).toEqual([{ filename: 'team-photo.png', content: Buffer.from('image') }]);
		// The photo has to be read before its file is removed.
		expect(vi.mocked(downloadUpload).mock.invocationCallOrder[0]).toBeLessThan(
			vi.mocked(removeUnusedUploads).mock.invocationCallOrder[0]
		);
	});

	it('links a photo hosted elsewhere, and still sends if an uploaded one is missing', async () => {
		const first = await setup();
		await db.update(teams).set({ photoUrl: 'https://example.com/us.jpg' });
		await deleteTeam(first.team.id, first.owner.user.id);
		expect(sent()[0].text).toContain('https://example.com/us.jpg');
		expect(sent()[0].attachments).toBeUndefined();

		send.mockClear();
		vi.spyOn(console, 'error').mockImplementationOnce(() => {});
		vi.mocked(downloadUpload).mockRejectedValueOnce(new Error('gone'));
		await db.delete(users);
		await db.delete(tags);
		const second = await setup();
		await deleteTeam(second.team.id, second.owner.user.id);
		expect(sent()).toHaveLength(2);
		expect(sent()[0].text).not.toContain('Photo');
	});

	it('is not sent when the delete is refused', async () => {
		const { member, team } = await setup();
		await expect(deleteTeam(team.id, member.user.id)).rejects.toThrow();
		expect(send).not.toHaveBeenCalled();
	});

	it('counts failures without undoing the delete', async () => {
		const { owner, team } = await setup();
		vi.spyOn(console, 'error').mockImplementation(() => {});
		send.mockResolvedValueOnce({ success: false, error: 'bounced' });

		const result = await deleteTeam(team.id, owner.user.id);

		expect(result).toEqual({ emailFailures: 1 });
		expect(emailWarning(result)).toContain('1 person');
		expect(emailWarning({ emailFailures: 0 })).toBeUndefined();
		expect(await db.select().from(teams)).toHaveLength(0);
	});
});

describe('emails for an account delete', () => {
	it('tells new owners, and sends a copy for teams that are deleted', async () => {
		const { owner, member, team } = await setup();
		const kept = await createTeam('kept', { createdByUserId: owner.user.id });
		await addMember(kept.id, { profileId: member.profile!.id });

		await deleteAccount(owner.user.id, new Map([[team.id, 'delete'], [kept.id, member.profile!.id]]));

		const bySubject = Object.groupBy(sent(), (m) => m.subject);
		expect(Object.keys(bySubject).sort()).toEqual([
			'Yes & <Co> was deleted from Comedy Connector',
			"You're now the owner of kept"
		]);
		expect(bySubject["You're now the owner of kept"]).toHaveLength(1);
		expect(bySubject["You're now the owner of kept"]![0]).toMatchObject({
			to: 'member@test.local',
			text: expect.stringContaining('/teams/kept')
		});
	});
});
