// Per-channel delivery with retries. No next/* or "@/" imports so node:test can load it.
import { send, type Message } from "./alerts.ts";
import { payload, type ChannelType } from "./alert-formats.ts";

export type Target = { id: string; type: ChannelType; url?: URL };
/** Outcome of a channel's last send this tick; error "" = delivered, `lost` = alerts given up on. */
export type Result = { id: string; error: string; lost: number };

/** Tries per alert, one per tick. */
export const MAX_ATTEMPTS = 10;
/** Alerts left waiting per channel after a tick; beyond it the oldest is dropped. */
export const MAX_QUEUE = 100;
/** A channel stops sending for this tick after this long, so a slow one cannot hold up the next evaluation. */
const FLUSH_MS = 20_000;

/** Send one alert to one channel; throws a short error without the URL. */
export async function sendTo(t: Target, m: Message): Promise<void> {
  if (!t.url) throw new Error("no usable URL");
  await send(t.url, payload(t.type, m));
}

/**
 * Returns deliver(targets, messages): queue the messages for every target, then send each target's queue in order, targets in parallel.
 * A failure stops only that target until the next call. Targets that are gone (disabled, deleted) lose their queue.
 * shortcut: queues live in memory, so a restart drops pending retries (the alerts stay in the history); store them if that ever matters.
 */
export function createDelivery(post = sendTo) {
  const queues = new Map<string, { message: Message; attempts: number }[]>();
  return async (targets: Target[], messages: Message[]): Promise<Result[]> => {
    for (const id of queues.keys()) if (!targets.some((t) => t.id === id)) queues.delete(id);
    const results = await Promise.all(
      targets.map(async (t): Promise<Result | undefined> => {
        const q = queues.get(t.id) ?? [];
        queues.set(t.id, q);
        q.push(...messages.map((message) => ({ message, attempts: 0 })));
        let lost = 0;
        let error: string | undefined;
        const until = Date.now() + FLUSH_MS;
        while (q.length && !error && Date.now() < until) {
          try {
            await post(t, q[0].message);
            error = "";
            q.shift();
          } catch (err) {
            error = (err as Error).message.slice(0, 200) || "failed";
            if (++q[0].attempts >= MAX_ATTEMPTS) {
              q.shift();
              lost++;
            }
          }
        }
        lost += q.splice(0, Math.max(0, q.length - MAX_QUEUE)).length;
        return error === undefined ? undefined : { id: t.id, error, lost };
      }),
    );
    return results.filter((r) => r !== undefined);
  };
}
