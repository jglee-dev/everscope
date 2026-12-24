"use server";
// Alert channel changes and test sends. Next.js rejects cross-origin calls (Origin vs Host); the admin role is checked here too,
// since actions are reachable by direct POST. Webhook URLs are secrets: they never go into redirects, errors or logs.
import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth/current-user";
import { FailureLimiter } from "@/lib/auth/rate-limit";
import { authSecret } from "@/lib/auth/session";
import { CHANNEL_LIMIT, ENV_ID, encryptUrl, ensureChannelTables, loadChannels, parseChannelForm, recordDelivery, saveChannel, TEST_WAIT_SEC, type ChannelError } from "@/lib/alert-channels";
import { sendTo } from "@/lib/alert-delivery";
import { buildMessage, envOptions, SAMPLE_ALERT } from "@/lib/alerts";
import { defaultLocale, hasLocale } from "@/i18n/config";

// One test per channel in this many seconds, counted before sending, so double clicks send once.
const tests = new FailureLimiter(1, TEST_WAIT_SEC * 1000);

/** op = add (name, type, url) | save (id, name, type, url: empty = keep) | enable | disable | delete | test (id). */
export async function manageChannel(form: FormData): Promise<void> {
  const { username } = await requireAdmin();
  const raw = String(form.get("locale") ?? "");
  const page = `/${hasLocale(raw) ? raw : defaultLocale}/alerts/channels`;
  function done(result: Record<string, string>): never {
    revalidatePath("/[lang]/alerts", "layout"); // this page and the "no channel" note on the others
    redirect(`${page}?${new URLSearchParams(result)}`);
  }
  const fail = (error: ChannelError): never => done({ error });

  await ensureChannelTables();
  const channels = await loadChannels();
  const op = form.get("op");
  const cur = channels.find((c) => c.id === form.get("id"));

  if (op === "add" || op === "save") {
    if (op === "save" && (!cur || cur.id === ENV_ID)) return fail("id");
    if (op === "add" && channels.filter((c) => c.id !== ENV_ID).length >= CHANNEL_LIMIT) return fail("limit");
    const r = parseChannelForm(form, op === "save");
    if (!r.ok) return fail(r.error);
    const { name, type, url } = r.value;
    const secret = authSecret();
    if (url && !secret) return fail("secret");
    const stored = url ? encryptUrl(url.toString(), secret!) : cur!.stored; // no url only when editing (parseChannelForm)
    const base = op === "save" ? cur! : { id: randomBytes(8).toString("hex"), enabled: true };
    await saveChannel({ id: base.id, enabled: base.enabled, name, type, stored }, username);
    done({ saved: name });
  }

  if (!cur) return fail("id");
  if (op === "test") {
    if (tests.blocked(cur.id)) return fail("wait");
    tests.fail(cur.id);
    let error = "";
    try {
      await sendTo(cur, buildMessage(SAMPLE_ALERT, { ...envOptions(), test: true }));
    } catch (err) {
      error = (err as Error).message.slice(0, 200);
    }
    await recordDelivery(cur.id, error);
    if (error) return fail("send");
    done({ tested: cur.name });
  }
  if (cur.id === ENV_ID) return fail("id"); // read-only
  if (op === "enable" || op === "disable") {
    await saveChannel({ ...cur, enabled: op === "enable" }, username);
    done({ saved: cur.name });
  }
  if (op === "delete") {
    await saveChannel(cur, username, true);
    done({ deleted: cur.name });
  }
  throw new Error("Unknown operation");
}
