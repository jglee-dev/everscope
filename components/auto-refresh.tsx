"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Re-renders the current Server Component tree every `seconds` (keeps client state). */
export default function AutoRefresh({ seconds = 10 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(id);
  }, [router, seconds]);
  return null;
}
