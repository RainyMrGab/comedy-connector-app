<script lang="ts">
	import type { PageData, ActionData } from './$types';
	import DeleteReview from '$components/ui/DeleteReview.svelte';
	import { countLabel } from '$utils/counts';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let summary = $derived(data.summary);
	let teams = $derived(countLabel(summary.teams, 'team'));
</script>

<svelte:head>
	<title>Delete Performer Profile | Comedy Connector</title>
</svelte:head>

<DeleteReview
	title="Delete your performer profile?"
	items={[
		'Your performer profile, including your highlights and what you are looking for',
		'Your public performer page and your place in the Performers list',
		countLabel(summary.tags, 'tag'),
		countLabel(summary.reactions, 'reaction')
	]}
	notes={[
		'Your account and your basic profile (name, photo, bio and training) are kept.',
		teams ? `You stay on ${teams}, shown by name without a link.` : null
	]}
	confirmLabel="DELETE PERFORMER PROFILE"
	cancelHref="/profile/performer"
	error={form && 'error' in form ? form.error : undefined}
/>
