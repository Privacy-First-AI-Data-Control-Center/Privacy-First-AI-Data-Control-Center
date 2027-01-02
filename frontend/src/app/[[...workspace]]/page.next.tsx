'use client';
import dynamic from 'next/dynamic';

// Auth, workspace selection and pairing fragments belong only in this browser.
const Workspace = dynamic(
  async () => {
    const { tokenStorage } = await import('../../lib/api');
    tokenStorage.clear();
    if (process.env.NODE_ENV === 'production' && 'serviceWorker' in navigator) {
      void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    }
    return import('../../App');
  },
  {
    ssr: false,
    loading: () => (
      <p className="p-6" role="status">
        Opening Privacy Control Center…
      </p>
    ),
  },
);
export default function Page() {
  return <Workspace />;
}
