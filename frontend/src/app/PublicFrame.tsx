import Image from 'next/image';
import Link from 'next/link';

export function PublicFrame({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto max-w-3xl px-5 py-10 sm:py-20">
      <header className="mb-10 flex flex-wrap items-center gap-3">
        <Image src="/icon-192.png" width={44} height={44} alt="" />
        <span className="font-semibold">Privacy Control Center</span>
      </header>
      {children}
      <nav
        aria-label="Public pages"
        className="mt-8 flex flex-wrap items-center gap-5 text-sm font-semibold text-blue-800"
      >
        <Link
          className="rounded-lg bg-blue-700 px-5 py-3 text-white"
          href="/login"
        >
          Sign in
        </Link>
        <Link href="/guide">Setup guide</Link>
        <Link href="/status" prefetch={false}>
          Service status
        </Link>
      </nav>
    </main>
  );
}
