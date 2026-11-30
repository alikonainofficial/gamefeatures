import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import Redis from 'ioredis';
import { PrismaService } from '../../prisma/prisma.service';
import { REDIS_CLIENT } from '../../redis/redis.module';
import { isPrismaError } from '../../common/prisma/is-prisma-error';
import { RawgAdapter, RawgGame } from './game-api/rawg.adapter';

type RawgSearchPage = {
  data: ReturnType<GamesService['mapRawgGame']>[];
  meta: { total: number; page: number; limit: number; totalPages: number };
};

/** RAWG search results are cached this long (a rebuildable cache: losing it costs only quota). */
const RAWG_SEARCH_CACHE_SECONDS = 24 * 60 * 60;

@Injectable()
export class GamesService {
  private readonly logger = new Logger(GamesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly rawgAdapter: RawgAdapter,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async searchRawg(query: string, page = 1, limit = 20) {
    this.ensureRawgConfigured();
    const normalized = query.trim().replace(/\s+/g, ' ').toLowerCase();
    const cacheKey = `rawg:search:v1:${page}:${limit}:${normalized}`;

    let result = await this.readCache(cacheKey);
    if (!result) {
      const response = await this.rawgAdapter.searchGames(normalized, page, limit);
      result = {
        data: response.results.map((game) => this.mapRawgGame(game)),
        meta: {
          total: response.count,
          page,
          limit,
          totalPages: Math.ceil(response.count / limit),
        },
      };
      await this.writeCache(cacheKey, result);
    }

    // Looked up on every request (not cached), so games imported since show up as local.
    const local = await this.prisma.game.findMany({
      where: { externalId: { in: result.data.map((game) => game.externalId) } },
      select: { externalId: true, slug: true },
    });
    const localSlugs = new Map(local.map((game) => [game.externalId, game.slug]));

    return {
      data: result.data.map((game) => ({ ...game, localSlug: localSlugs.get(game.externalId) ?? null })),
      meta: result.meta,
    };
  }

  async importFromRawg(externalId: string) {
    // Check if already imported
    const existing = await this.prisma.game.findUnique({
      where: { externalId },
    });

    if (existing) {
      return existing;
    }

    this.ensureRawgConfigured();

    // Fetch from RAWG
    const rawgGame = await this.rawgAdapter.getGameById(externalId);
    if (!rawgGame) {
      throw new NotFoundException('Game not found in RAWG');
    }

    try {
      return await this.prisma.game.create({
        data: {
          externalId: String(rawgGame.id),
          slug: rawgGame.slug,
          name: rawgGame.name,
          coverImageUrl: rawgGame.background_image,
          description: rawgGame.description_raw || null,
          releaseDate: rawgGame.released ? new Date(rawgGame.released) : null,
          platforms: rawgGame.platforms?.map((p) => p.platform.name) || [],
          genres: rawgGame.genres?.map((g) => g.name) || [],
        },
      });
    } catch (error) {
      // Two users imported the same game at once: return the row the other request created.
      // Any other clash (e.g. a different game with the same slug) stays a 409 via the filter.
      if (isPrismaError(error, 'P2002')) {
        const winner = await this.prisma.game.findUnique({ where: { externalId } });
        if (winner) return winner;
      }
      throw error;
    }
  }

  async findAll(page = 1, limit = 20, search?: string) {
    const skip = (page - 1) * limit;
    const where = search
      ? { name: { contains: search, mode: 'insensitive' as const } }
      : {};

    const [games, total] = await Promise.all([
      this.prisma.game.findMany({
        where,
        include: {
          _count: {
            select: { featureRequests: true, gameFollows: true },
          },
        },
        // Games people are discussing first; the rest alphabetically.
        orderBy: [{ featureRequests: { _count: 'desc' } }, { name: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.game.count({ where }),
    ]);

    return {
      data: games.map((g) => ({
        ...g,
        requestsCount: g._count.featureRequests,
        followersCount: g._count.gameFollows,
        _count: undefined,
      })),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  async findBySlug(slug: string, userId?: string) {
    const game = await this.prisma.game.findUnique({
      where: { slug },
      include: {
        devUser: {
          select: {
            id: true,
            username: true,
            avatarUrl: true,
          },
        },
        _count: {
          select: { featureRequests: true, gameFollows: true },
        },
      },
    });

    if (!game) {
      throw new NotFoundException('Game not found');
    }

    let isFollowing = false;
    if (userId) {
      const follow = await this.prisma.follow.findFirst({
        where: {
          followerId: userId,
          gameId: game.id,
          followType: 'GAME',
        },
      });
      isFollowing = !!follow;
    }

    return {
      ...game,
      requestsCount: game._count.featureRequests,
      followersCount: game._count.gameFollows,
      isFollowing,
      _count: undefined,
    };
  }

  async findById(id: string) {
    const game = await this.prisma.game.findUnique({
      where: { id },
    });

    if (!game) {
      throw new NotFoundException('Game not found');
    }

    return game;
  }

  private ensureRawgConfigured(): void {
    if (!this.rawgAdapter.isConfigured()) {
      throw new ServiceUnavailableException('Game search is not available');
    }
  }

  /** Cache read that never fails the request: a Redis problem just means asking RAWG again. */
  private async readCache(key: string): Promise<RawgSearchPage | null> {
    try {
      const cached = await this.redis.get(key);
      return cached ? (JSON.parse(cached) as RawgSearchPage) : null;
    } catch (error) {
      this.logger.warn(`RAWG search cache read failed: ${(error as Error).message}`);
      return null;
    }
  }

  private async writeCache(key: string, value: RawgSearchPage): Promise<void> {
    try {
      await this.redis.set(key, JSON.stringify(value), 'EX', RAWG_SEARCH_CACHE_SECONDS);
    } catch (error) {
      this.logger.warn(`RAWG search cache write failed: ${(error as Error).message}`);
    }
  }

  private mapRawgGame(game: RawgGame) {
    return {
      externalId: String(game.id),
      slug: game.slug,
      name: game.name,
      coverImageUrl: game.background_image,
      releaseDate: game.released,
      platforms: game.platforms?.map((p) => p.platform.name) || [],
      genres: game.genres?.map((g) => g.name) || [],
    };
  }
}
