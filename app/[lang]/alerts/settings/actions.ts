"use server";
// Server Action for the alert rule form. Next.js rejects cross-origin calls (Origin vs Host); the user is checked here too,
// since actions are reachable by direct POST.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { exec } from "@/lib/clickhouse";
import { currentUser } from "@/lib/auth/current-user";
import { ensureAlertTables, parseRuleForm, saveRuleSql } from "@/lib/alert-rules";
import { defaultLocale, hasLocale } from "@/i18n/config";

export async function saveAlertRule(form: FormData): Promise<void> {
  const user = await currentUser();
  if (!user) throw new Error("Unauthorized");
  const raw = String(form.get("locale") ?? "");
  const page = `/${hasLocale(raw) ? raw : defaultLocale}/alerts/settings`;
  const r = parseRuleForm(form);
  if (!r.ok) redirect(`${page}?${new URLSearchParams({ error: r.error, for: String(form.get("service") ?? "").slice(0, 200) })}`);
  await ensureAlertTables();
  const { sql, params } = saveRuleSql(r.value, user);
  await exec(sql, params);
  revalidatePath("/[lang]/alerts", "layout"); // the settings page and the history (muted / off chips)
  redirect(`${page}?${new URLSearchParams({ saved: r.value.service })}`);
}
