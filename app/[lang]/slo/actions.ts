"use server";
// SLO create / edit / delete. Next.js rejects cross-origin calls (Origin vs Host); the admin role is checked here too,
// since actions are reachable by direct POST.
import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { exec } from "@/lib/clickhouse";
import { requireAdmin } from "@/lib/auth/current-user";
import { deleteSloSql, ensureSloTable, parseSloForm, saveSloSql, SLO_ID } from "@/lib/slo";
import { defaultLocale, hasLocale } from "@/i18n/config";

const listPage = (form: FormData) => {
  const raw = String(form.get("locale") ?? "");
  return `/${hasLocale(raw) ? raw : defaultLocale}/slo`;
};

export async function saveSlo(form: FormData): Promise<void> {
  const { username } = await requireAdmin();
  const list = listPage(form);
  const r = parseSloForm(form);
  if (!r.ok) {
    // Back to the form that was sent: the SLO's page when editing, the list when creating.
    const id = String(form.get("id") ?? "");
    redirect(`${SLO_ID.test(id) ? `${list}/${id}` : list}?${new URLSearchParams({ error: r.error })}`);
  }
  const id = r.value.id ?? randomBytes(8).toString("hex");
  await ensureSloTable();
  const { sql, params } = saveSloSql(r.value, id, username);
  await exec(sql, params);
  revalidatePath("/[lang]/slo", "layout");
  redirect(`${list}/${id}?${new URLSearchParams({ service: r.value.service, saved: r.value.name })}`);
}

export async function deleteSlo(form: FormData): Promise<void> {
  const { username } = await requireAdmin();
  const list = listPage(form);
  const id = String(form.get("id") ?? "");
  if (!SLO_ID.test(id)) redirect(`${list}?${new URLSearchParams({ error: "id" })}`);
  await ensureSloTable();
  const { sql, params } = deleteSloSql(id, username);
  await exec(sql, params);
  revalidatePath("/[lang]/slo", "layout");
  redirect(`${list}?${new URLSearchParams({ service: String(form.get("service") ?? ""), deleted: "1" })}`);
}
