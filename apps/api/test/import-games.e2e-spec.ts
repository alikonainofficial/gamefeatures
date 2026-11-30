import { execFile } from 'child_process';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { join } from 'path';
import { promisify } from 'util';
import { createTestApp, TestApp } from './utils/create-test-app';
import { createGame } from './utils/factories';
import { resetState } from './utils/reset';

const REPO_ROOT = join(__dirname, '..', '..', '..');
const run = promisify(execFile);

/** RAWG-shaped game list entries, ids 1001 upwards. */
const rawgGames = Array.from({ length: 90 }, (_, i) => {
  const id = 1001 + i;
  return {
    id,
    slug: `rawg-game-${id}`,
    name: `RAWG Game ${id}`,
    background_image: `https://media.rawg.io/media/games/${id}.jpg`,
    released: '2020-05-01',
    platforms: [{ platform: { id: 4, name: 'PC', slug: 'pc' } }],
    genres: [{ id: 1, name: 'Action', slug: 'action' }],
  };
});

/** A fake RAWG `GET /games` that records the queries it gets. */
function fakeRawg() {
  const requests: URLSearchParams[] = [];
  let failWith: number | null = null;
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://fake');
    requests.push(url.searchParams);
    if (failWith) {
      res.writeHead(failWith).end('{}');
      return;
    }
    const page = Number(url.searchParams.get('page'));
    const size = Number(url.searchParams.get('page_size'));
    const results = rawgGames.slice((page - 1) * size, page * size);
    const next = page * size < rawgGames.length ? 'more' : null;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ count: rawgGames.length, next, previous: null, results }));
  });
  return {
    requests,
    failWith: (status: number | null) => (failWith = status),
    start: () =>
      new Promise<string>((resolve) =>
        server.listen(0, '127.0.0.1', () =>
          resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api`),
        ),
      ),
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// 8.2: `pnpm db:import-games` fills the library with RAWG's most popular games.
describe('Import popular games script (e2e)', () => {
  let t: TestApp;
  const rawg = fakeRawg();
  let baseUrl: string;

  const importGames = (env: Record<string, string | undefined>) =>
    run('pnpm', ['--filter', '@game-review/database', 'import-games'], {
      cwd: REPO_ROOT,
      env: { ...process.env, RAWG_API_BASE_URL: baseUrl, RAWG_API_KEY: 'test-key', ...env },
      encoding: 'utf8',
    });

  beforeAll(async () => {
    t = await createTestApp();
    baseUrl = await rawg.start();
  });

  beforeEach(async () => {
    await resetState(t);
    rawg.requests.length = 0;
    rawg.failWith(null);
  });

  afterAll(async () => {
    await rawg.stop();
    await t.app.close();
  });

  it('imports the requested number of most-added games, 40 per page, keeping existing games as they are', async () => {
    // Already in the database: the same RAWG game (edited locally), and another game using a slug RAWG also uses.
    await createGame(t, { externalId: '1005', slug: 'local-1005', name: 'Local Edition', isVerified: true });
    await createGame(t, { externalId: 'other', slug: 'rawg-game-1010', name: 'Slug Taken' });

    const { stdout } = await importGames({ IMPORT_GAMES_COUNT: '85' });

    expect(rawg.requests.map((q) => q.get('page'))).toEqual(['1', '2', '3']);
    for (const q of rawg.requests) {
      expect(q.get('key')).toBe('test-key');
      expect(q.get('ordering')).toBe('-added');
      expect(q.get('page_size')).toBe('40');
    }
    expect(stdout).toContain('83 new games');
    expect(stdout).not.toContain('test-key'); // the key is never printed

    expect(await t.prisma.game.count()).toBe(2 + 83);
    const imported = await t.prisma.game.findUnique({ where: { externalId: '1001' } });
    expect(imported).toMatchObject({
      slug: 'rawg-game-1001',
      name: 'RAWG Game 1001',
      coverImageUrl: 'https://media.rawg.io/media/games/1001.jpg',
      platforms: ['PC'],
      genres: ['Action'],
    });
    expect(imported!.releaseDate!.toISOString()).toBe('2020-05-01T00:00:00.000Z');
    expect(await t.prisma.game.findUnique({ where: { externalId: '1005' } })).toMatchObject({
      slug: 'local-1005',
      name: 'Local Edition',
      isVerified: true,
    });
    expect(await t.prisma.game.findUnique({ where: { externalId: '1086' } })).toBeNull(); // only 85 asked
  });

  it('is idempotent: a second run adds nothing', async () => {
    await importGames({ IMPORT_GAMES_COUNT: '50' });
    const { stdout } = await importGames({ IMPORT_GAMES_COUNT: '50' });

    expect(stdout).toContain('0 new games');
    expect(await t.prisma.game.count()).toBe(50);
  });

  it('refuses to run without RAWG_API_KEY', async () => {
    await expect(importGames({ RAWG_API_KEY: '' })).rejects.toMatchObject({
      stderr: expect.stringContaining('RAWG_API_KEY is required'),
    });
    expect(rawg.requests).toHaveLength(0);
  });

  it('stops with a clear error when RAWG fails', async () => {
    rawg.failWith(401);

    await expect(importGames({ IMPORT_GAMES_COUNT: '10' })).rejects.toMatchObject({
      stderr: expect.stringContaining('RAWG answered HTTP 401'),
    });
    expect(await t.prisma.game.count()).toBe(0);
  });
});
