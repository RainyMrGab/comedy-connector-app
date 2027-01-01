import { escapeHtml } from './escape';

/** Everything the public team page showed. */
export interface TeamProfileCopy {
	name: string;
	/** Labels such as "Open to new members". */
	flags: string[];
	tags: string[];
	description: string | null;
	form: string | null;
	lookingFor: string | null;
	videoUrl: string | null;
	/** Set only when the photo is hosted elsewhere. Uploaded photos are attached instead. */
	photoUrl: string | null;
	primaryContactName: string | null;
	/** People as "Name" or "Name (dates)". */
	members: string[];
	alumni: string[];
	coaches: string[];
	previousCoaches: string[];
}

interface TeamDeletedEmailParams {
	name: string;
	team: TeamProfileCopy;
	hasPhotoAttached: boolean;
	siteUrl: string;
}

/** Labelled sections in page order, leaving out empty ones. */
function sections({ team, hasPhotoAttached }: TeamDeletedEmailParams): [string, string | string[]][] {
	const all: [string, string | string[] | null][] = [
		['About', team.description],
		['Form / style', team.form],
		['Status', team.flags],
		['Tags', team.tags],
		['Looking for', team.lookingFor],
		['Video', team.videoUrl],
		['Photo', hasPhotoAttached ? 'Attached to this email' : team.photoUrl],
		['Primary contact', team.primaryContactName],
		['Members', team.members],
		['Coaches', team.coaches],
		['Alumni', team.alumni],
		['Previous coaches', team.previousCoaches]
	];
	return all.filter((section): section is [string, string | string[]] => !!section[1]?.length);
}

export function subject({ team }: TeamDeletedEmailParams): string {
	return `${team.name} was deleted from Comedy Connector`;
}

export function html(params: TeamDeletedEmailParams): string {
	const body = sections(params)
		.map(([label, value]) => {
			const content = Array.isArray(value)
				? `<ul style="margin: 0; padding-left: 20px;">${value.map((v) => `<li>${escapeHtml(v)}</li>`).join('')}</ul>`
				: `<div style="white-space: pre-line; line-height: 1.6;">${escapeHtml(value)}</div>`;
			return `  <h3 style="font-size: 14px; margin: 20px 0 6px;">${label}</h3>\n  ${content}`;
		})
		.join('\n');

	return `
<div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
  <p>Hi ${escapeHtml(params.name)},</p>
  <p>The owner of <strong>${escapeHtml(params.team.name)}</strong> deleted the team from Comedy Connector. This can't be undone, so here is a copy of everything on its page. Your own account and profiles haven't changed.</p>
  <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />
  <h2 style="font-size: 20px; margin: 0;">${escapeHtml(params.team.name)}</h2>
${body}
  <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />
  <p style="color: #9ca3af; font-size: 12px;">Sent via <a href="${escapeHtml(params.siteUrl)}" style="color: #7c3aed;">Comedy Connector</a> because you were on this team.</p>
</div>`;
}

export function text(params: TeamDeletedEmailParams): string {
	const body = sections(params)
		.map(([label, value]) =>
			Array.isArray(value)
				? `${label}:\n${value.map((v) => `- ${v}`).join('\n')}`
				: `${label}:\n${value}`
		)
		.join('\n\n');

	return `Hi ${params.name},

The owner of ${params.team.name} deleted the team from Comedy Connector. This can't be undone, so here is a copy of everything on its page. Your own account and profiles haven't changed.

---

${params.team.name}

${body}

---

Sent via Comedy Connector because you were on this team.`;
}
