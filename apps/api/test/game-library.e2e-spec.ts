import { createTestApp, TestApp } from './utils/create-test-app';
import { createGame, createRequest, createUser } from './utils/factories';
import { resetState } from './utils/reset';

// 8.1: RAWG search is shown to every visitor of the games search page, so it must work (or say
// clearly that it can't) without a key, spend as little of RAWG's monthly quota as possible,
// and tell the UI which results are already in the database.
describe('Game library: RAWG search and games order (e2e)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp();
  });

  beforeEach(async () => {
    await resetState(t);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await t.app.close();
  });

  const searchRawg = (query: string, extra = '') =>
    t.http().get(`/api/v1/games/search/rawg?query=${encodeURIComponent(query)}${extra}`);

  describe('without a RAWG key', () => {
    beforeEach(() => {
      t.rawg.configured = false;
    });

    it('search is 503 and never calls RAWG', async () => {
      const spy = jest.spyOn(t.rawg, 'searchGames');

      const res = await searchRawg('halo').expect(503);

      expect(res.body.message).toBe('Game search is not available');
      expect(spy).not.toHaveBeenCalled();
    });

    it('import is 503 and never calls RAWG', async () => {
      const user = await createUser(t);
      const spy = jest.spyOn(t.rawg, 'getGameById');

      await t
        .http()
        .post('/api/v1/games/import/42')
        .set('Authorization', `Bearer ${user.token}`)
        .expect(503);

      expect(spy).not.toHaveBeenCalled();
    });
  });

  it('marks results that are already in the database with their local slug', async () => {
    t.rawg.add({ id: 7, name: 'Halo Infinite' });
    t.rawg.add({ id: 8, name: 'Halo 3' });
    await createGame(t, { externalId: '7', slug: 'halo-infinite-local', name: 'Halo Infinite' });

    const res = await searchRawg('halo').expect(200);

    const byId = Object.fromEntries(res.body.data.map((g: { externalId: string }) => [g.externalId, g]));
    expect(byId['7'].localSlug).toBe('halo-infinite-local');
    expect(byId['8'].localSlug).toBeNull();
  });

  it('caches results per query (normalised) and page, so repeat searches cost no RAWG requests', async () => {
    t.rawg.add({ id: 1, name: 'Hollow Knight' });
    const spy = jest.spyOn(t.rawg, 'searchGames');

    const first = await searchRawg('Hollow Knight').expect(200);
    const again = await searchRawg('  hollow   KNIGHT ').expect(200);
    expect(again.body).toEqual(first.body);
    expect(spy).toHaveBeenCalledTimes(1);

    await searchRawg('hollow knight', '&page=2').expect(200);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it('a cached result still reflects games imported since (localSlug is looked up per request)', async () => {
    t.rawg.add({ id: 5, name: 'Celeste' });
    await searchRawg('celeste').expect(200);

    await createGame(t, { externalId: '5', slug: 'celeste', name: 'Celeste' });
    const res = await searchRawg('celeste').expect(200);

    expect(res.body.data[0].localSlug).toBe('celeste');
  });

  it('still answers from RAWG when the Redis cache fails', async () => {
    t.rawg.add({ id: 3, name: 'Hades' });
    jest.spyOn(t.redis, 'get').mockRejectedValue(new Error('redis down'));
    jest.spyOn(t.redis, 'set').mockRejectedValue(new Error('redis down'));

    const res = await searchRawg('hades').expect(200);

    expect(res.body.data[0]).toMatchObject({ name: 'Hades' });
  });

  it('limits RAWG searches to 30 per minute per client', async () => {
    t.rawg.add({ id: 9, name: 'Doom' });
    for (let i = 0; i < 30; i++) {
      await searchRawg('doom').expect(200);
    }
    await searchRawg('doom').expect(429);
  });

  it('lists games with the most feature requests first, then by name', async () => {
    const author = await createUser(t);
    const quiet = await createGame(t, { name: 'Alpha Quiet' });
    const busy = await createGame(t, { name: 'Zeta Busy' });
    const some = await createGame(t, { name: 'Mid Some' });
    await createRequest(t, author, busy.id);
    await createRequest(t, author, busy.id);
    await createRequest(t, author, some.id);

    const res = await t.http().get('/api/v1/games').expect(200);

    expect(res.body.data.map((g: { id: string }) => g.id)).toEqual([busy.id, some.id, quiet.id]);
  });
});
