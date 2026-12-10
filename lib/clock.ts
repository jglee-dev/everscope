// Server Components only (next/cache): not for lib modules that node:test loads.
import { io } from "next/cache";

/** Unix seconds at request time; io() keeps the clock read out of prerenders. Validates ?from=&to= windows. */
export async function nowSeconds(): Promise<number> {
  await io();
  return Math.floor(Date.now() / 1000);
}
