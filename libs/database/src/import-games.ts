/**
 * `pnpm db:import-games`: fills the game library with RAWG's most popular games
 * (most added to RAWG users' libraries). Idempotent and additive: games already in the
 * database, matched by RAWG id or by slug, are left exactly as they are.
 *
 * Environment:
 *   DATABASE_URL        the database to fill (on Neon, use the direct URL)
 *   RAWG_API_KEY        required; a free key from https://rawg.io/apidocs
 *   IMPORT_GAMES_COUNT  how many games to fetch (default 500, max 2000); RAWG returns 40
 *                       per request, so 500 games cost 13 of the free plan's 20,000 a month
 *   RAWG_API_BASE_URL   override for tests (default https://api.rawg.io/api)
 *
 * RAWG's free plan requires a link to RAWG on every page that shows its data: the web app's
 * footer has it.
 */
import { Prisma, PrismaClient } from '@prisma/client';

const PAGE_SIZE = 40; // RAWG's maximum
const DEFAULT_COUNT = 500;
const MAX_COUNT = 2000;
const REQUEST_TIMEOUT_MS = 15_000;

interface RawgListGame {
  id: number;
  slug: string;
  name: string;
  background_image: string | null;
  released: string | null;
  platforms: Array<{ platform: { name: string } }> | null;
  genres: Array<{ name: string }> | null;
}

interface RawgListResponse {
  next: string | null;
  results: RawgListGame[];
}

function readConfig() {
  const apiKey = process.env.RAWG_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('RAWG_API_KEY is required (get a free key at https://rawg.io/apidocs).');
  }
  const requested = Number(process.env.IMPORT_GAMES_COUNT ?? DEFAULT_COUNT);
  if (!Number.isInteger(requested) || requested < 1 || requested > MAX_COUNT) {
    throw new Error(`IMPORT_GAMES_COUNT must be a whole number from 1 to ${MAX_COUNT}.`);
  }
  const baseUrl = (process.env.RAWG_API_BASE_URL || 'https://api.rawg.io/api').replace(/\/+$/, '');
  return { apiKey, count: requested, baseUrl };
}

async function fetchPage(baseUrl: string, apiKey: string, page: number): Promise<RawgListResponse> {
  const query = new URLSearchParams({
    key: apiKey,
    ordering: '-added',
    page: String(page),
    page_size: String(PAGE_SIZE),
  });
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/games?${query}`, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    // Never include the URL: it contains the API key.
    throw new Error(`Could not reach RAWG (page ${page}): ${(error as Error).name}`);
  }
  if (!response.ok) {
    throw new Error(`RAWG answered HTTP ${response.status} for page ${page}. Check RAWG_API_KEY.`);
  }
  return (await response.json()) as RawgListResponse;
}

function toGameRow(game: RawgListGame): Prisma.GameCreateManyInput {
  return {
    externalId: String(game.id),
    slug: game.slug,
    name: game.name,
    coverImageUrl: game.background_image,
    releaseDate: game.released ? new Date(game.released) : null,
    platforms: game.platforms?.map((p) => p.platform.name) ?? [],
    genres: game.genres?.map((g) => g.name) ?? [],
  };
}

async function main() {
  const { apiKey, count, baseUrl } = readConfig();
  const prisma = new PrismaClient();
  let fetched = 0;
  let inserted = 0;

  try {
    for (let page = 1; fetched < count; page++) {
      const { results, next } = await fetchPage(baseUrl, apiKey, page);
      const games = results.slice(0, count - fetched).filter((game) => game.name && game.slug);
      fetched += games.length;

      // skipDuplicates: a game already present (same RAWG id or slug) is left untouched.
      const { count: added } = await prisma.game.createMany({
        data: games.map(toGameRow),
        skipDuplicates: true,
      });
      inserted += added;
      console.log(`Page ${page}: ${games.length} games from RAWG, ${added} new.`);

      if (!next || results.length === 0) break;
    }
  } finally {
    await prisma.$disconnect();
  }

  console.log(
    `Done: ${inserted} new games, ${fetched - inserted} already in the library (${fetched} fetched from RAWG).`,
  );
}

main().catch((error: Error) => {
  console.error(`✗ ${error.message}`);
  process.exitCode = 1;
});
