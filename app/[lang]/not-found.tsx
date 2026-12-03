import Link from "next/link";
import { getDictionary, getLocale } from "@/i18n/dictionary";

export default async function NotFound() {
  const [locale, { common }] = await Promise.all([getLocale(), getDictionary()]);
  return (
    <div className="py-16 text-center space-y-3">
      <h1 className="text-xl font-semibold">{common.notFound}</h1>
      <Link href={`/${locale}`} className="inline-block text-sm text-sky-600 dark:text-sky-400 hover:underline">
        {common.backHome}
      </Link>
    </div>
  );
}
