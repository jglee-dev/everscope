// One-screen page layouts (pages marked data-fit-screen; the `fit` variant is >= 1280x760, see app/globals.css).

/** First panel of a column: natural height up to 60%, no cap when the next panel rendered nothing. */
export const FIT_FIRST = "fit:max-h-[60%] fit:shrink-0 fit:has-[+:empty]:max-h-none";

/**
 * On fit screens a panel shrinks to its share of the column and scrolls inside, with tighter headings and table cells.
 * Empty when its section renders nothing, so no stray border.
 * `label`: for a panel with nothing focusable inside, so keyboard users can still scroll it (Safari does not make scrollers focusable).
 */
export default function FitPanel({ className = "", label, children }: { className?: string; label?: string; children: React.ReactNode }) {
  return (
    <div
      {...(label && { tabIndex: 0, role: "region", "aria-label": label })}
      className={`min-w-0 empty:hidden fit:min-h-0 fit:overflow-auto fit:rounded-lg fit:border fit:border-black/10 fit:px-3 fit:py-2 dark:fit:border-white/10 fit:[&_h2]:text-base fit:[&_table]:text-xs fit:[&_td]:px-2 fit:[&_td]:py-1 fit:[&_th]:px-2 fit:[&_th]:py-1 ${className}`}
    >
      {children}
    </div>
  );
}
