export default function App() {
  return (
    <div className="min-h-screen bg-white p-4 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <header className="mb-4 border-b border-zinc-200 pb-3 dark:border-zinc-800">
        <h1 className="text-lg font-semibold tracking-tight">UmActually</h1>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          Playback-synced YouTube fact-checking
        </p>
      </header>
      <main className="rounded-lg border border-zinc-200 bg-zinc-50 p-4 text-sm text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
        Open a YouTube video with English captions to begin.
      </main>
    </div>
  );
}
