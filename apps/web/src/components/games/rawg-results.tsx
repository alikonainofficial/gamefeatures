'use client';

import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Loader2, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { useAuthStore } from '@/lib/stores/auth-store';
import {
  importErrorMessage,
  rawgCardAction,
  RawgResult,
  visibleRawgResults,
} from '@/lib/rawg';

interface RawgResultsProps {
  search: string;
  /** Slugs of the local results already shown above, so they aren't listed twice. */
  shownSlugs: string[];
}

/**
 * "More games from RAWG": lets people find any game, not just the ones in the library, and add
 * it. Renders nothing while loading fails or when RAWG isn't configured (503) or has no matches.
 */
export function RawgResults({ search, shownSlugs }: RawgResultsProps) {
  const router = useRouter();
  const signedIn = useAuthStore((state) => state.isAuthenticated);
  const [results, setResults] = useState<RawgResult[] | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setResults(null);
    setError('');
    api
      .get<{ data: RawgResult[] }>(`/games/search/rawg?query=${encodeURIComponent(search)}&limit=12`)
      .then((response) => !cancelled && setResults(response.data))
      .catch(() => !cancelled && setResults([]));
    return () => {
      cancelled = true;
    };
  }, [search]);

  const visible = results ? visibleRawgResults(results, shownSlugs) : [];
  if (visible.length === 0) return null;

  const addGame = async (externalId: string) => {
    setAdding(externalId);
    setError('');
    try {
      const game = await api.post<{ slug: string }>(`/games/import/${externalId}`, {});
      router.push(`/games/${game.slug}`);
    } catch (err) {
      setError(importErrorMessage(err));
      setAdding(null);
    }
  };

  return (
    <section className="mt-12" aria-labelledby="rawg-results-heading">
      <h2 id="rawg-results-heading" className="text-xl font-semibold text-gray-900">
        More games from RAWG
      </h2>
      <p className="text-gray-600 mt-1">
        Not in the library yet? Add a game to start collecting feature requests for it.
      </p>
      {error && (
        <p role="alert" className="mt-4 bg-red-50 border border-red-200 text-red-700 px-4 py-2 rounded-lg text-sm">
          {error}
        </p>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6 mt-6">
        {visible.map((game) => {
          const action = rawgCardAction(game, signedIn);
          const year = game.releaseDate ? new Date(game.releaseDate).getFullYear() : null;
          return (
            <div
              key={game.externalId}
              className="bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden flex flex-col"
            >
              <div className="relative aspect-[16/9] bg-gray-100">
                {game.coverImageUrl ? (
                  <Image src={game.coverImageUrl} alt={game.name} fill className="object-cover" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center text-gray-400">
                    No Image
                  </div>
                )}
              </div>
              <div className="p-4 flex flex-col flex-1">
                <h3 className="font-semibold text-gray-900 truncate" title={game.name}>
                  {game.name}
                </h3>
                <p className="text-sm text-gray-500 mt-1">
                  {[year, game.genres.slice(0, 2).join(', ')].filter(Boolean).join(' · ') || ' '}
                </p>
                <div className="mt-auto pt-4">
                  {action.kind === 'view' && (
                    <Link href={action.href} className="text-sm font-medium text-primary-600 hover:underline">
                      Already in the library: view →
                    </Link>
                  )}
                  {action.kind === 'sign-in' && (
                    <Link href={action.href} className="text-sm font-medium text-primary-600 hover:underline">
                      Sign in to add this game
                    </Link>
                  )}
                  {action.kind === 'add' && (
                    <button
                      type="button"
                      onClick={() => addGame(game.externalId)}
                      disabled={adding !== null}
                      className="inline-flex items-center gap-1.5 text-sm font-medium bg-primary-600 text-white px-3 py-1.5 rounded-md hover:bg-primary-700 disabled:opacity-50"
                    >
                      {adding === game.externalId ? (
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden />
                      ) : (
                        <Plus className="w-4 h-4" aria-hidden />
                      )}
                      Add game
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
