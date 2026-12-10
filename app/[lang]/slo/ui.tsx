// Pieces shared by the SLO list and detail pages (Server Components).
import { SLIS, WINDOWS, type Slo, type SloError, type SloStatus } from "@/lib/slo";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";
import { saveSlo } from "./actions";

export type T = Dictionary["slo"];

const field = "rounded border border-black/15 bg-background px-2 py-1 dark:border-white/20";
const primary = "rounded bg-foreground px-3 py-1 font-medium text-background hover:opacity-90";
export const link = "text-sky-700 hover:underline dark:text-sky-400";

export const STATUS_CLASS: Record<SloStatus, string> = {
  ok: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200",
  risk: "bg-amber-100 text-amber-900 dark:bg-amber-950/60 dark:text-amber-200",
  exhausted: "bg-red-100 text-red-900 dark:bg-red-950/60 dark:text-red-200",
};

/** The objective in words: "99.9% of requests without error". */
export const objective = (s: Slo, t: T) => t.sliText[s.sli].replace("{t}", String(s.target)).replace("{ms}", String(s.thresholdMs));

/** ?saved / ?deleted / ?error message after a form post. */
export function FormMessage({ sp, t }: { sp: Record<string, string | string[] | undefined>; t: T }) {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const error = one(sp.error) as SloError | undefined;
  if (error && Object.hasOwn(t.errors, error)) return <p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">{t.errors[error]}</p>;
  const saved = one(sp.saved)?.slice(0, 100);
  if (saved) return <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">{t.saved.replace("{name}", saved)}</p>;
  if (one(sp.deleted)) return <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">{t.deleted}</p>;
  return null;
}

/** Create (no `slo`) or edit form; admins only (saveSlo checks again). `services` = known names to pick from, `service` = create default. */
export function SloForm({ locale, t, slo, services = [], service }: { locale: Locale; t: T; slo?: Slo; services?: string[]; service?: string }) {
  const f = t.form;
  const label = "flex flex-col gap-0.5 text-xs";
  return (
    <form action={saveSlo} className="flex flex-wrap items-end gap-2 text-sm">
      <input type="hidden" name="locale" value={locale} />
      {slo && <input type="hidden" name="id" value={slo.id} />}
      <label className={label}>
        <span className="opacity-70">{f.name}</span>
        <input name="name" required maxLength={100} defaultValue={slo?.name} className={`${field} w-48`} />
      </label>
      <label className={label}>
        <span className="opacity-70">{f.service}</span>
        <input name="service" required maxLength={200} list="slo-services" defaultValue={slo?.service ?? service} className={`${field} w-40`} />
        <datalist id="slo-services">
          {services.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </label>
      <label className={label}>
        <span className="opacity-70">{f.endpoint}</span>
        <input name="endpoint" maxLength={300} defaultValue={slo?.endpoint} className={`${field} w-56 font-mono`} />
      </label>
      <label className={label}>
        <span className="opacity-70">{f.sli}</span>
        <select name="sli" defaultValue={slo?.sli ?? "availability"} className={field}>
          {SLIS.map((s) => (
            <option key={s} value={s}>
              {t.slis[s]}
            </option>
          ))}
        </select>
      </label>
      <label className={label}>
        <span className="opacity-70">{f.threshold}</span>
        <input name="threshold" type="number" min={1} max={600000} step="any" defaultValue={slo?.thresholdMs || ""} className={`${field} w-28 text-right tabular-nums`} />
      </label>
      <label className={label}>
        <span className="opacity-70">{f.target}</span>
        <input name="target" type="number" required min={50} max={99.999} step="any" defaultValue={slo?.target ?? 99.9} className={`${field} w-24 text-right tabular-nums`} />
      </label>
      <label className={label}>
        <span className="opacity-70">{f.window}</span>
        <select name="window" defaultValue={slo?.windowDays ?? 30} className={field}>
          {WINDOWS.map((w) => (
            <option key={w} value={w}>
              {t.windows[w]}
            </option>
          ))}
        </select>
      </label>
      <button type="submit" className={primary}>
        {f.save}
      </button>
    </form>
  );
}
