/** Shown when the server has no TEAMS_WEBHOOK_URL: the scheduler starts only when it is set. Presence only (the value is a secret). */
export default function OffNote({ text }: { text: string }) {
  if (process.env.TEAMS_WEBHOOK_URL) return null;
  return (
    <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
      {text}
    </p>
  );
}
