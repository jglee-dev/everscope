"use server";
// Error group triage (resolve / ignore / reopen / assign). Next.js rejects cross-origin calls (Origin vs Host); the admin role
// is checked here too, since actions are reachable by direct POST.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { exec } from "@/lib/clickhouse";
import { requireAdmin } from "@/lib/auth/current-user";
import { listUsers } from "@/lib/auth/users";
import { errorSearch, isGroupId, parseErrorParams } from "@/lib/errors";
import { ensureErrorStatusTable, loadStatusHistory, parseStatusForm, saveStatusSql } from "@/lib/error-status";
import { defaultLocale, hasLocale } from "@/i18n/config";

export async function saveErrorStatus(form: FormData): Promise<void> {
  const { username } = await requireAdmin();
  const raw = String(form.get("locale") ?? "");
  const id = String(form.get("id") ?? "");
  // Back to the same view of the group (range, scope, list filters), re-parsed so only known params survive.
  const view = new URLSearchParams(errorSearch(parseErrorParams(new URLSearchParams(String(form.get("view") ?? "")), Math.floor(Date.now() / 1000))));
  // A bad id (forged form) goes back to the list, which shows no form errors: no param then.
  const back = (k: string, v: string) => {
    if (isGroupId(id)) view.set(k, v);
    return `/${hasLocale(raw) ? raw : defaultLocale}/errors${isGroupId(id) ? `/${id}` : ""}?${view}`;
  };
  const users = new Set((await listUsers()).filter((u) => !u.disabled).map((u) => u.username));
  const r = parseStatusForm(form, users);
  if (!r.ok) redirect(back("error", r.error));
  await ensureErrorStatusTable();
  const [cur] = await loadStatusHistory(r.value.id, 1);
  const { sql, params } = saveStatusSql(r.value, cur, username);
  await exec(sql, params);
  revalidatePath("/[lang]/errors", "layout");
  redirect(back("saved", "1"));
}
