import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { importErrorMessage, rawgCardAction, RawgResult, visibleRawgResults } from './rawg';

const result = (externalId: string, localSlug: string | null = null): RawgResult => ({
  externalId,
  slug: `rawg-${externalId}`,
  name: `Game ${externalId}`,
  coverImageUrl: null,
  releaseDate: null,
  platforms: [],
  genres: [],
  localSlug,
});

describe('visibleRawgResults', () => {
  it('hides games already shown in the local results above', () => {
    const results = [result('1', 'halo'), result('2', 'halo-2'), result('3')];
    expect(visibleRawgResults(results, ['halo']).map((r) => r.externalId)).toEqual(['2', '3']);
  });
});

describe('rawgCardAction', () => {
  it('links to the game page when the game is already in the library', () => {
    expect(rawgCardAction(result('1', 'halo'), true)).toEqual({ kind: 'view', href: '/games/halo' });
    expect(rawgCardAction(result('1', 'halo'), false)).toEqual({ kind: 'view', href: '/games/halo' });
  });

  it('offers to add it when signed in, and to sign in otherwise', () => {
    expect(rawgCardAction(result('2'), true)).toEqual({ kind: 'add' });
    expect(rawgCardAction(result('2'), false)).toEqual({ kind: 'sign-in', href: '/login' });
  });
});

describe('importErrorMessage', () => {
  it('explains the hourly import limit', () => {
    expect(importErrorMessage(new ApiError(429, 'ThrottlerException'))).toMatch(/limit/i);
  });

  it('explains when RAWG is unavailable or slow', () => {
    for (const status of [502, 503, 504]) {
      expect(importErrorMessage(new ApiError(status, 'x'))).toMatch(/RAWG/);
    }
  });

  it('falls back to a generic message', () => {
    expect(importErrorMessage(new Error('boom'))).toBe("Couldn't add this game. Please try again.");
  });
});
