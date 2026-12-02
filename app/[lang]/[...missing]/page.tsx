import { notFound } from "next/navigation";

// Unmatched paths under a locale get the localized app/[lang]/not-found.tsx instead of Next's default 404.
export default function CatchAll() {
  notFound();
}
