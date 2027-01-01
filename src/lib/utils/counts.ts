/** "1 member", "3 members". Returns null for zero, so lists can leave it out. */
export function countLabel(count: number, singular: string, plural = `${singular}s`): string | null {
	if (count === 0) return null;
	return `${count} ${count === 1 ? singular : plural}`;
}
