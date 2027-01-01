import { escapeHtml } from './escape';

interface TeamOwnershipEmailParams {
	name: string;
	teamName: string;
	previousOwnerName: string;
	teamUrl: string;
	siteUrl: string;
}

export function subject({ teamName }: TeamOwnershipEmailParams): string {
	return `You're now the owner of ${teamName}`;
}

export function html(params: TeamOwnershipEmailParams): string {
	const teamUrl = escapeHtml(params.teamUrl);
	return `
<div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
  <p>Hi ${escapeHtml(params.name)},</p>
  <p>${escapeHtml(params.previousOwnerName)} deleted their Comedy Connector account and made you the owner of <strong>${escapeHtml(params.teamName)}</strong>. You don't need to do anything to accept.</p>
  <p>As the owner, you can keep editing the team as before, and you're the only person who can delete it.</p>
  <p style="margin: 28px 0;">
    <a href="${teamUrl}" style="background: #1c1c1c; color: #fff; padding: 12px 18px; text-decoration: none; font-weight: 700;">View the team</a>
  </p>
  <hr style="border: none; border-top: 1px solid #e5e7eb; margin: 24px 0;" />
  <p style="color: #9ca3af; font-size: 12px;">Sent via <a href="${escapeHtml(params.siteUrl)}" style="color: #7c3aed;">Comedy Connector</a>.</p>
</div>`;
}

export function text(params: TeamOwnershipEmailParams): string {
	return `Hi ${params.name},

${params.previousOwnerName} deleted their Comedy Connector account and made you the owner of ${params.teamName}. You don't need to do anything to accept.

As the owner, you can keep editing the team as before, and you're the only person who can delete it.

View the team: ${params.teamUrl}

Sent via Comedy Connector.`;
}
