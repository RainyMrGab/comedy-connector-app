<script lang="ts">
	import type { Snippet } from 'svelte';
	import { enhance } from '$app/forms';
	import { goto, invalidateAll } from '$app/navigation';
	import { TriangleAlert } from 'lucide-svelte';
	import { toastStore } from '$stores/toast.svelte';

	let {
		title,
		items,
		notes = [],
		confirmLabel,
		cancelHref,
		disabled = false,
		error,
		onDeleted,
		children
	}: {
		title: string;
		/** What will be deleted. Empty entries are left out. */
		items: (string | null)[];
		/** What else the user should know, such as what is kept. */
		notes?: (string | null)[];
		confirmLabel: string;
		cancelHref: string;
		disabled?: boolean;
		error?: string;
		onDeleted?: () => void;
		/** Extra form fields, shown between the lists and the buttons. */
		children?: Snippet;
	} = $props();

	let deleting = $state(false);
	const shownItems = $derived(items.filter((item) => item !== null));
	const shownNotes = $derived(notes.filter((note) => note !== null));

	type DeleteResult = {
		type: string;
		data?: { error?: string; message?: string; warning?: string; redirectTo?: string };
	};
</script>

<div class="delete-page">
	<h1 class="page-title">{title}</h1>

	<div class="warning" role="note">
		<TriangleAlert size={20} color="var(--zine-accent)" />
		<p><strong>This can't be undone.</strong> Everything listed here will be permanently deleted.</p>
	</div>

	{#if error}
		<div class="form-error-banner" role="alert">{error}</div>
	{/if}

	<h2 class="list-title">WILL BE DELETED</h2>
	<ul class="list">
		{#each shownItems as item}
			<li>{item}</li>
		{/each}
	</ul>

	{#if shownNotes.length > 0}
		<h2 class="list-title">GOOD TO KNOW</h2>
		<ul class="list">
			{#each shownNotes as note}
				<li>{note}</li>
			{/each}
		</ul>
	{/if}

	<form
		method="POST"
		use:enhance={() => {
			deleting = true;
			return async ({ result, update }: { result: DeleteResult; update: (options?: { reset?: boolean }) => Promise<void> }) => {
				if (result.type === 'success' && result.data?.redirectTo) {
					onDeleted?.();
					toastStore.success(result.data.message ?? 'Deleted.');
					if (result.data.warning) toastStore.warning(result.data.warning);
					await goto(result.data.redirectTo, { invalidateAll: true, replaceState: true });
				} else if (result.type === 'failure') {
					toastStore.error(result.data?.error ?? 'Could not delete. Please try again.');
					await update({ reset: false });
					// The data has changed since the page loaded, so show what is true now.
					await invalidateAll();
				} else {
					toastStore.error('Something went wrong. Refresh the page to check before trying again.');
				}
				deleting = false;
			};
		}}
	>
		{@render children?.()}
		<div class="actions">
			<a href={cancelHref} class="btn-outline">CANCEL</a>
			<button type="submit" class="btn-accent" disabled={disabled || deleting}>
				{deleting ? 'DELETING…' : confirmLabel}
			</button>
		</div>
	</form>
</div>

<style>
	.delete-page { max-width: 640px; margin: 0 auto; padding: 48px 32px; }
	.page-title { font-family: var(--font-heading); font-size: 32px; line-height: 1.2; color: var(--zine-primary); margin: 0 0 24px; overflow-wrap: anywhere; }
	.warning { display: flex; align-items: flex-start; gap: 12px; border: 2px solid var(--zine-accent); padding: 16px; margin-bottom: 32px; }
	.warning p { margin: 0; font-size: 15px; line-height: 1.5; }
	.warning :global(svg) { flex-shrink: 0; margin-top: 1px; }
	.list-title { font-family: var(--font-body); font-size: 12px; font-weight: 700; letter-spacing: 0.12em; color: var(--zine-muted); margin: 0 0 8px; }
	.list { list-style: disc; margin: 0 0 28px; padding-left: 20px; font-size: 15px; line-height: 1.7; overflow-wrap: anywhere; }
	.actions { display: flex; gap: 16px; flex-wrap: wrap; align-items: center; }
	.actions button:disabled { opacity: 0.5; cursor: not-allowed; }
	@media (max-width: 480px) { .delete-page { padding: 32px 20px; } }
</style>
