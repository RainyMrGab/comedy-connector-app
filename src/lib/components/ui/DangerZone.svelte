<script lang="ts">
	let {
		description,
		href,
		label
	}: { description: string; href: string; label: string } = $props();
</script>

<section class="danger-zone" aria-labelledby="danger-zone-title">
	<h2 id="danger-zone-title" class="danger-title">DANGER ZONE</h2>
	<div class="danger-row">
		<p class="danger-text">{description}</p>
		<a {href} class="btn-outline danger-link">{label}</a>
	</div>
</section>

<style>
	.danger-zone { border: 2px solid var(--zine-accent); padding: 20px; margin-top: 48px; }
	.danger-title { font-family: var(--font-body); font-size: 12px; font-weight: 700; letter-spacing: 0.12em; color: var(--zine-accent); margin: 0 0 12px; }
	.danger-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
	.danger-text { font-size: 14px; line-height: 1.5; margin: 0; flex: 1; min-width: 200px; }
	.danger-link { color: var(--zine-accent); border-color: var(--zine-accent); }
</style>
