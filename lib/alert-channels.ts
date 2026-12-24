// Alert channels: table, URL encryption, form validation, load and save.
// No next/* or "@/" imports so node:test and scripts/db-migrate.ts can load it.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { exec, query } from "./clickhouse.ts";
import { webhookUrl } from "./alerts.ts";
import { CHANNEL_TYPES, type ChannelType } from "./alert-formats.ts";
import { authSecret } from "./auth/session.ts";

// One row per save; the newest per id wins (FINAL). Deleting writes a row with deleted = 1 and no url.
const CHANNELS_DDL = `
CREATE TABLE IF NOT EXISTS everscope_alert_channels (
  id String, name String, type LowCardinality(String), url String, enabled Bool, deleted Bool,
  updated DateTime64(3), updated_by String
) ENGINE = ReplacingMergeTree(updated) ORDER BY id`;
// Last delivery per channel, apart from the channel rows so a send never writes a channel version. error '' = delivered.
const DELIVERIES_DDL = `
CREATE TABLE IF NOT EXISTS everscope_alert_deliveries (id String, ts DateTime64(3), error String)
ENGINE = ReplacingMergeTree(ts) ORDER BY id`;

let ready = false;
/** Create the channel tables if missing (pages, the action, the alert scheduler and db:migrate call this). */
export async function ensureChannelTables(): Promise<void> {
  if (ready) return;
  await exec(CHANNELS_DDL);
  await exec(DELIVERIES_DDL);
  ready = true;
}

export const CHANNEL_LIMIT = 20;
/** Seconds between two test messages to one channel. */
export const TEST_WAIT_SEC = 10;
/** Id of the read-only channel that TEAMS_WEBHOOK_URL defines (stored ids are 16 hex characters). */
export const ENV_ID = "env";

// --- URL encryption: AES-256-GCM, base64url(iv 12 | tag 16 | ciphertext), key derived from AUTH_SECRET for this purpose only ---

const keyOf = (secret: string) => Buffer.from(hkdfSync("sha256", secret, "", "everscope alert channel url", 32));

export function encryptUrl(url: string, secret: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keyOf(secret), iv);
  const data = Buffer.concat([c.update(url, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString("base64url");
}

/** The URL, or undefined when it cannot be decrypted (AUTH_SECRET changed, damaged row). */
export function decryptUrl(stored: string, secret: string): string | undefined {
  try {
    const b = Buffer.from(stored, "base64url");
    const d = createDecipheriv("aes-256-gcm", keyOf(secret), b.subarray(0, 12), { authTagLength: 16 });
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
  } catch {
    return undefined;
  }
}

/** webhookUrl() for channels made in the UI: its http://localhost exception is off in production, and fetch refuses user:password@. */
export function channelUrl(raw: string | undefined, production = process.env.NODE_ENV === "production"): URL | undefined {
  const u = webhookUrl(raw);
  return u && !u.username && !u.password && (u.protocol === "https:" || !production) ? u : undefined;
}

// --- Channels ---

/** Server only: `url` is a secret, show nothing but its host. No `url` = unusable (undecryptable or invalid), it must be entered again. */
export type Channel = { id: string; name: string; type: ChannelType; stored: string; url?: URL; enabled: boolean; updated: number; updatedBy: string };

export const usable = (c: Channel) => c.enabled && !!c.url;

/** The TEAMS_WEBHOOK_URL channel, if set (no name: the page labels it). */
export function envChannel(): Channel[] {
  const raw = process.env.TEAMS_WEBHOOK_URL;
  return raw ? [{ id: ENV_ID, name: "", type: "teams", stored: "", url: webhookUrl(raw), enabled: true, updated: 0, updatedBy: "" }] : [];
}

/** Every channel, the environment one first. */
export async function loadChannels(): Promise<Channel[]> {
  const rows = await query<Omit<Channel, "url">>(
    `SELECT id, name, type, url AS stored, enabled, toUnixTimestamp64Milli(updated) AS updated, updated_by AS updatedBy
     FROM everscope_alert_channels FINAL WHERE NOT deleted ORDER BY name, id`,
  );
  const secret = authSecret();
  return [...envChannel(), ...rows.map((r) => ({ ...r, url: secret ? channelUrl(decryptUrl(r.stored, secret)) : undefined }))];
}

export type ChannelInput = { name: string; type: ChannelType; url?: URL };
export type ChannelError = "id" | "name" | "type" | "url" | "limit" | "secret" | "wait" | "send";

/** Validate the add / edit form; an empty URL is allowed only when editing (`url` undefined = keep the current one). */
export function parseChannelForm(
  form: { get(k: string): unknown },
  editing: boolean,
  production?: boolean,
): { ok: true; value: ChannelInput } | { ok: false; error: ChannelError } {
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v.trim() : "";
  };
  const name = str("name");
  if (!name || name.length > 100) return { ok: false, error: "name" };
  const type = CHANNEL_TYPES.find((t) => t === str("type"));
  if (!type) return { ok: false, error: "type" };
  const raw = str("url");
  if (!raw && editing) return { ok: true, value: { name, type } };
  const url = raw.length <= 2000 ? channelUrl(raw, production) : undefined;
  return url ? { ok: true, value: { name, type, url } } : { ok: false, error: "url" };
}

/**
 * Insert the next version of a channel.
 * shortcut: callers read, change and write, so two admins changing one channel at the same instant can lose one change; fine for a handful of admins.
 */
export const saveChannel = (c: Pick<Channel, "id" | "name" | "type" | "stored" | "enabled">, user: string, deleted = false) =>
  exec(
    `INSERT INTO everscope_alert_channels (id, name, type, url, enabled, deleted, updated, updated_by)
     SELECT {id:String}, {name:String}, {type:String}, {url:String}, {enabled:UInt8}, {deleted:UInt8}, now64(3), {user:String}`,
    { id: c.id, name: c.name, type: c.type, url: deleted ? "" : c.stored, enabled: Number(c.enabled), deleted: Number(deleted), user },
  );

export type Delivery = { id: string; ts: number; error: string };
export const loadDeliveries = () =>
  query<Delivery>("SELECT id, toUnixTimestamp64Milli(ts) AS ts, error FROM everscope_alert_deliveries FINAL");

/** `error` = "" for a delivered message, else a short text without the URL. */
export const recordDelivery = (id: string, error: string) =>
  exec("INSERT INTO everscope_alert_deliveries (id, ts, error) SELECT {id:String}, now64(3), {error:String}", { id, error });
