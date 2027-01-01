import { describe, expect, it } from 'vitest';
import { performerProfileSchema, teamSchema } from './validation';

describe('validation messages', () => {
	it('explains length limits in plain words', () => {
		const team = teamSchema.safeParse({ name: 'x'.repeat(101), lookingFor: 'x'.repeat(501) });
		expect(team.error?.flatten().fieldErrors).toEqual({
			name: ['Must be at most 100 characters'],
			lookingFor: ['Must be at most 500 characters']
		});

		const highlight = { type: 'link', url: 'https://example.com' };
		const performer = performerProfileSchema.safeParse({ highlights: Array(6).fill(highlight) });
		expect(performer.error?.flatten().fieldErrors).toEqual({
			highlights: ['Must have at most 5 items']
		});
	});

	it('keeps custom messages and allows blank links', () => {
		const team = teamSchema.safeParse({ name: 'x', photoUrl: '', videoUrl: 'nope' });
		expect(team.error?.flatten().fieldErrors).toEqual({
			name: ['Team name must be at least 2 characters'],
			videoUrl: ['Invalid URL']
		});
	});
});
