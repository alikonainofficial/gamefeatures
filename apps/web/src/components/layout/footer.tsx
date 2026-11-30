import { DEMO_MODE } from '@/lib/demo';

export function Footer() {
  return (
    <footer className="border-t border-gray-200 py-6 text-center text-sm text-gray-500 space-y-1">
      {DEMO_MODE && <p>Demo data may be reset. Please don&apos;t post personal information.</p>}
      {/* RAWG's free API plan requires an active link to RAWG on every page that shows its data. */}
      <p>
        Game data and images from{' '}
        <a
          href="https://rawg.io"
          target="_blank"
          rel="noopener noreferrer"
          className="text-gray-600 underline hover:text-gray-800"
        >
          RAWG
        </a>
        .
      </p>
    </footer>
  );
}
