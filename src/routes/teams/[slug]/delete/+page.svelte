<script lang="ts">
	import type { PageData, ActionData } from './$types';
	import DeleteReview from '$components/ui/DeleteReview.svelte';
	import { countLabel } from '$utils/counts';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let team = $derived(data.team);
	let summary = $derived(data.summary);
	let emailed = $derived(countLabel(summary.emails, 'other person', 'other people'));
</script>

<svelte:head>
	<title>Delete {team.name} | Comedy Connector</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<DeleteReview
	title="Delete {team.name}?"
	items={[
		`The team page for ${team.name}, with its description, photo and links`,
		countLabel(summary.members, 'current member listing'),
		countLabel(summary.alumni, 'alumni listing'),
		countLabel(summary.coaches, 'coach listing'),
		countLabel(summary.invitations, 'pending invitation'),
		countLabel(summary.tags, 'tag'),
		countLabel(summary.reactions, 'reaction'),
		countLabel(summary.messages, 'saved contact message')
	]}
	notes={[
		'Members and coaches keep their own accounts and profiles.',
		emailed ? `${emailed} on this team will be emailed a copy of everything on its page.` : null
	]}
	confirmLabel="DELETE TEAM"
	cancelHref="/teams/{team.slug}/edit"
	error={form && 'error' in form ? form.error : undefined}
/>
