'use client';

import * as React from 'react';
import { Search, ShieldAlert, Sparkles } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { ExceptionListClient } from './_components/exception-list-client';
import { SEARCH_DEBOUNCE_MS } from '@/lib/review-search';

export default function ExceptionsPage() {
  const [searchTerm, setSearchTerm] = React.useState('');
  // Wait 300ms after typing: one server search, not one per letter.
  // While waiting, the list says "Searching…" instead of showing
  // the old count as if it matched (PR46 retest).
  const [debouncedSearch, setDebouncedSearch] = React.useState('');
  React.useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(searchTerm), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [searchTerm]);
  // "3 · Approve" anchor scroll lives in ExceptionListClient: it
  // scrolls when the anchor/groups appear after load and on hash
  // change (a fixed 350ms timer missed slow loads).

  return (
    <div className="flex flex-col min-h-full min-w-0 max-w-full overflow-x-auto space-y-4 pb-12">
      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 mb-5 shrink-0">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
              2 · Check &amp; 3 · Approve
            </h1>
            <Badge
              variant="outline"
              className="text-xs font-semibold border-primary/30 text-primary bg-primary/5"
            >
              <Sparkles className="w-3 h-3 mr-1" />
              Need your OK
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            Check each row, pick what it was for, then approve. Nothing is recorded without your OK.
          </p>
        </div>

        <div className="flex items-center gap-2 w-full md:w-auto">
          <div className="relative w-full md:w-72">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              type="search"
              placeholder="Search by payee, amount or memo..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              onKeyDown={(e) => {
                // Enter searches now. It never approves a row.
                if (e.key === 'Enter') {
                  e.preventDefault();
                  setDebouncedSearch(searchTerm);
                }
              }}
              aria-label="Search rows by name, amount or memo"
              className="pl-9 bg-background min-h-11 text-xs rounded-lg border-border/80"
            />
          </div>
        </div>
      </div>

      {/* Main Client Master-Detail View */}
      <ExceptionListClient
        searchTerm={debouncedSearch}
        searchPending={searchTerm !== debouncedSearch}
      />
    </div>
  );
}
