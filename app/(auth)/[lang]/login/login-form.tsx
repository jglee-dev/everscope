"use client";

import { useActionState, useEffect, useRef } from "react";
import { login } from "@/lib/auth/actions";
import type { en } from "@/i18n/auth";

const field =
  "w-full rounded border border-black/15 bg-transparent px-3 py-2 text-sm outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/30 dark:border-white/15 dark:focus:border-blue-400 dark:focus:ring-blue-400/30";

export default function LoginForm({ locale, next, t }: { locale: string; next: string; t: typeof en }) {
  const [state, action, pending] = useActionState(login, undefined);
  const password = useRef<HTMLInputElement>(null);
  // The submit button is disabled while pending, which drops focus; put it back where the user retypes.
  useEffect(() => {
    if (state?.error) password.current?.focus();
  }, [state]);
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="next" value={next} />
      <div className="space-y-1.5">
        <label htmlFor="username" className="block text-sm font-medium">
          {t.username}
        </label>
        <input
          id="username"
          name="username"
          defaultValue={state?.username}
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          required
          autoFocus
          maxLength={64}
          className={field}
        />
      </div>
      <div className="space-y-1.5">
        <label htmlFor="password" className="block text-sm font-medium">
          {t.password}
        </label>
        <input ref={password} id="password" name="password" type="password" autoComplete="current-password" required className={field} />
      </div>
      <p role="alert" className="min-h-5 text-sm text-red-600 dark:text-red-400">
        {/* emptied while pending so a repeated identical error is announced again */}
        {!pending && state?.error ? t[state.error] : ""}
      </p>
      <button
        type="submit"
        disabled={pending}
        className="w-full rounded bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-wait disabled:opacity-60 dark:bg-blue-500 dark:hover:bg-blue-600"
      >
        {pending ? t.submitting : t.submit}
      </button>
    </form>
  );
}
