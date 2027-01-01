<script lang="ts">
	import { untrack } from 'svelte';
	import type { PageData, ActionData } from './$types';
	import DeleteReview from '$components/ui/DeleteReview.svelte';
	import { authStore } from '$stores/auth.svelte';
	import { countLabel } from '$utils/counts';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let summary = $derived(data.summary);

	// A team nobody can take over can only be deleted, but the user still has to pick that.
	let choices = $state<Record<string, string>>(
		untrack(() => Object.fromEntries(data.summary.ownedTeams.map((team) => [team.id, ''])))
	);

	// A chosen person can stop being eligible after a failed attempt reloads the page.
	let undecided = $derived(
		summary.ownedTeams.some(
			(team) =>
				choices[team.id] !== 'delete' &&
				!team.candidates.some((candidate) => candidate.profileId === choices[team.id])
		)
	);
	let teamsToDelete = $derived(summary.ownedTeams.filter((team) => choices[team.id] === 'delete'));
	let keptOn = $derived(
		summary.rosterTeams.filter((team) => choices[team.id] !== 'delete').map((team) => team.name)
	);
</script>

<svelte:head>
	<title>Delete Account | Comedy Connector</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<DeleteReview
	title="Delete your account?"
	items={[
		`Your login for ${data.email}`,
		summary.profileName ? `Your profile, ${summary.profileName}, with your photo, bio and contact details` : null,
		summary.hasPerformerProfile ? 'Your performer profile, with its highlights and tags' : null,
		summary.hasCoachProfile ? 'Your coach profile, with its tags' : null,
		countLabel(summary.reactionsReceived, 'reaction on your profiles', 'reactions on your profiles'),
		countLabel(summary.reactionsGiven, 'reaction you gave', 'reactions you gave'),
		countLabel(summary.messagesReceived, 'contact message sent to you', 'contact messages sent to you'),
		countLabel(summary.messagesSent, 'contact message you sent', 'contact messages you sent'),
		...teamsToDelete.map((team) => `The team ${team.name}, with its roster and everything on its page`)
	]}
	notes={[
		keptOn.length > 0
			? `Your name stays on these team rosters, without a link: ${keptOn.join(', ')}. To remove it, ask the team to take you off before you delete your account.`
			: null,
		...teamsToDelete
			.filter((team) => team.emails > 0)
			.map((team) => `${countLabel(team.emails, 'person', 'people')} on ${team.name} will be emailed a copy of everything on its page.`),
		'You can sign up again later, but nothing will be restored.'
	]}
	confirmLabel="DELETE ACCOUNT"
	cancelHref="/profile"
	disabled={undecided}
	error={form && 'error' in form ? form.error : undefined}
	onDeleted={() => authStore.clearUser()}
>
	{#if summary.ownedTeams.length > 0}
		<fieldset class="teams zine-form">
			<legend>TEAMS YOU OWN</legend>
			<p class="hint">Choose a new owner for each team, or delete it. New owners take over right away.</p>
			{#each summary.ownedTeams as team (team.id)}
				<div class="team">
					<label for="team-{team.id}">{team.name}</label>
					<select id="team-{team.id}" name="team:{team.id}" bind:value={choices[team.id]} required>
						<option value="" disabled>Choose…</option>
						{#each team.candidates as candidate (candidate.profileId)}
							<option value={candidate.profileId}>Make {candidate.name} the owner</option>
						{/each}
						<option value="delete">Delete this team</option>
					</select>
					{#if team.candidates.length === 0}
						<p class="hint">No other current members have an account, so this team can only be deleted.</p>
					{/if}
				</div>
			{/each}
		</fieldset>
	{/if}
</DeleteReview>

<style>
	.teams { gap: 0; border: var(--zine-border); padding: 16px 20px 20px; margin: 0 0 28px; min-width: 0; }
	.teams legend { font-size: 12px; font-weight: 700; letter-spacing: 0.12em; padding: 0 8px; }
	.team { margin-top: 16px; }
	.team label { display: block; font-weight: 700; margin-bottom: 6px; overflow-wrap: anywhere; }
	.team select { width: 100%; }
	.hint { font-size: 13px; line-height: 1.5; margin: 6px 0 0; }
</style>
