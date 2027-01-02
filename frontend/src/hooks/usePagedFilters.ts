import { useEffect, useState } from 'react';

export function usePagedFilters<T extends object>(initial: T | (() => T)) {
  const [draft, setDraft] = useState<T>(initial);
  const [filters, setFilters] = useState(draft);
  const [page, setPage] = useState(1);

  function apply(next: T) {
    setDraft(next);
    setFilters(next);
    setPage(1);
  }

  useEffect(() => {
    if (draft === filters) return;
    const timer = window.setTimeout(() => {
      setFilters(draft);
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [draft, filters]);

  return { draft, setDraft, filters, apply, page, setPage };
}
