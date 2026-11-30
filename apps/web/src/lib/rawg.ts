import { ApiError } from './api';

/** One result of `GET /games/search/rawg`. `localSlug` is set when the game is already in the library. */
export interface RawgResult {
  externalId: string;
  slug: string;
  name: string;
  coverImageUrl: string | null;
  releaseDate: string | null;
  platforms: string[];
  genres: string[];
  localSlug: string | null;
}

export type RawgCardAction =
  | { kind: 'view'; href: string }
  | { kind: 'add' }
  | { kind: 'sign-in'; href: string };

/** RAWG results minus the games already listed in the local results on the same page. */
export function visibleRawgResults(results: RawgResult[], shownSlugs: string[]): RawgResult[] {
  const shown = new Set(shownSlugs);
  return results.filter((result) => !(result.localSlug && shown.has(result.localSlug)));
}

/** What a RAWG result card offers: open the game, add it, or sign in to add it. */
export function rawgCardAction(result: RawgResult, signedIn: boolean): RawgCardAction {
  if (result.localSlug) return { kind: 'view', href: `/games/${result.localSlug}` };
  return signedIn ? { kind: 'add' } : { kind: 'sign-in', href: '/login' };
}

export function importErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 429) {
      return "You've reached the limit for adding games (10 an hour). Please try again later.";
    }
    if (error.status === 502 || error.status === 503 || error.status === 504) {
      return "RAWG isn't responding right now, so this game can't be added. Please try again later.";
    }
  }
  return "Couldn't add this game. Please try again.";
}
