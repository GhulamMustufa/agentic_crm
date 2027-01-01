'use client';

import * as React from 'react';
import Link from 'next/link';
import { Trash2, Users } from 'lucide-react';
import { toast } from 'sonner';
import { showFriendlyError } from '@/lib/friendly-toast';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Chip } from '@/components/shared/chip';
import { ConfirmModal } from '@/components/shared/confirm-modal';
import { EmptyState } from '@/components/shared/empty-state';
import { FilterBar } from '@/components/shared/filter-bar';
import { PageHeader } from '@/components/shared/page-header';
import { SkeletonList } from '@/components/shared/skeleton-list';
import { useCounterpartiesQuery, useInvoicesQuery } from '@/hooks/use-dashboard-queries';
import { useTenantCurrency } from '@/hooks/use-tenant-currency';
import { apiClient } from '@/lib/api-client';
import { formatCurrency } from '@/lib/formatters';
import { contactDirectory } from '@/lib/qa-gate';

/**
 * Contacts directory: every customer and supplier in one place,
 * with invoice count and money still owed. Names link to their
 * invoices; delete only works when no invoices/payments use them.
 */
export default function ContactsPage() {
  // Read the URL after mount only: reading window during first
  // render breaks hydration (server HTML differs from client).
  const [search, setSearch] = React.useState('');
  const [contactId, setContactId] = React.useState('');
  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setSearch(params.get('search') || '');
    setContactId(params.get('id') || '');
  }, []);
  const [typeFilter, setTypeFilter] = React.useState<'ALL' | 'CUSTOMER' | 'VENDOR'>('ALL');
  const [pendingDelete, setPendingDelete] = React.useState<{ id: string; name: string } | null>(
    null,
  );
  const tenantCurrency = useTenantCurrency();
  const {
    data: contacts = [],
    isLoading: contactsLoading,
    isError: contactsError,
    refetch: refetchContacts,
  } = useCounterpartiesQuery();
  const {
    data: invoices = [],
    isLoading: invoicesLoading,
    isError: invoicesError,
    refetch: refetchInvoices,
  } = useInvoicesQuery();
  const isLoading = contactsLoading || invoicesLoading;
  const isError = contactsError || invoicesError;
  const refetch = async () => {
    await Promise.all([refetchContacts(), refetchInvoices()]);
  };

  // Link from an invoice carries the exact contact id, so duplicate
  // names never open the wrong contact.
  const visibleContacts = contactId ? contacts.filter((c) => c.id === contactId) : contacts;
  const rows = contactDirectory(
    visibleContacts,
    invoices,
    contactId ? '' : search,
    typeFilter,
    tenantCurrency || 'MYR',
  );

  const handleDelete = async () => {
    if (!pendingDelete) return;
    try {
      await apiClient.delete(`/counterparties/${pendingDelete.id}`);
      toast.success(`Deleted ${pendingDelete.name}.`);
      setPendingDelete(null);
      await refetch();
    } catch (err) {
      showFriendlyError(err, {
        fallbackTitle: 'Could not delete contact',
        onAction: () => void handleDelete(),
      });
    }
  };

  const typeLabel = (type: string) =>
    type === 'CUSTOMER' ? 'Customer' : type === 'VENDOR' ? 'Supplier' : 'Customer + supplier';

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Contacts" help="Customers and suppliers, and money still owed." />
      <FilterBar
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search name…"
        searchLabel="Search contacts"
        count={isLoading ? undefined : `${rows.length} shown`}
      >
        <Chip selected={typeFilter === 'ALL'} onClick={() => setTypeFilter('ALL')}>
          All
        </Chip>
        <Chip selected={typeFilter === 'CUSTOMER'} onClick={() => setTypeFilter('CUSTOMER')}>
          Customers
        </Chip>
        <Chip selected={typeFilter === 'VENDOR'} onClick={() => setTypeFilter('VENDOR')}>
          Suppliers
        </Chip>
      </FilterBar>

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <SkeletonList rows={6} label="Loading contacts" />
          ) : isError ? (
            <div className="p-4">
              <EmptyState
                icon={Users}
                title="Could not load contacts"
                description="The server did not answer. Your contacts and invoices are still there — nothing was lost."
                actionLabel="Try again"
                onAction={() => void refetch()}
              />
            </div>
          ) : rows.length === 0 ? (
            <div className="p-4">
              <EmptyState
                icon={Users}
                title={search ? `No contacts match “${search}”` : 'No contacts yet'}
                description="Contacts appear here when you create an invoice or supplier bill."
                actionLabel="Go to invoices"
                actionHref="/invoices"
              />
            </div>
          ) : (
            <>
              <div className="hidden md:block overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Name</TableHead>
                      <TableHead>Type</TableHead>
                      <TableHead className="text-right">Invoices</TableHead>
                      <TableHead className="text-right">Owes you</TableHead>
                      <TableHead className="text-right">You owe</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((row) => (
                      <TableRow key={row.id}>
                        <TableCell className="font-medium">
                          <Link
                            href={`/invoices?contactId=${encodeURIComponent(row.id)}`}
                            className="text-primary hover:underline"
                          >
                            {row.legalName}
                          </Link>
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="text-xs">
                            {typeLabel(row.type)}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {row.invoiceCount}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {row.owedToYou > 0 ? formatCurrency(row.owedToYou, tenantCurrency) : '—'}
                          {row.hasOtherCurrencyOwed ? (
                            <div className="text-[11px] text-muted-foreground">
                              + other currency
                            </div>
                          ) : null}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {row.youOwe > 0 ? formatCurrency(row.youOwe, tenantCurrency) : '—'}
                        </TableCell>
                        <TableCell className="text-right">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="min-h-11 text-xs text-rose-500"
                            aria-label={`Delete ${row.legalName}`}
                            onClick={() => setPendingDelete({ id: row.id, name: row.legalName })}
                          >
                            <Trash2 className="w-3.5 h-3.5 mr-1" />
                            Delete
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <div className="md:hidden divide-y divide-border">
                {rows.map((row) => (
                  <div key={row.id} className="p-4 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <Link
                        href={`/invoices?contactId=${encodeURIComponent(row.id)}`}
                        className="font-semibold text-primary hover:underline break-words"
                      >
                        {row.legalName}
                      </Link>
                      <Badge variant="outline" className="text-xs shrink-0">
                        {typeLabel(row.type)}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {row.invoiceCount} invoice{row.invoiceCount === 1 ? '' : 's'}
                      {row.owedToYou > 0
                        ? ` · owes you ${formatCurrency(row.owedToYou, tenantCurrency)}`
                        : ''}
                      {row.youOwe > 0
                        ? ` · you owe ${formatCurrency(row.youOwe, tenantCurrency)}`
                        : ''}
                      {row.hasOtherCurrencyOwed ? ' · + other currency owed' : ''}
                    </p>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="min-h-11 text-xs text-rose-500 px-0"
                      aria-label={`Delete ${row.legalName}`}
                      onClick={() => setPendingDelete({ id: row.id, name: row.legalName })}
                    >
                      <Trash2 className="w-3.5 h-3.5 mr-1" />
                      Delete
                    </Button>
                  </div>
                ))}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {pendingDelete ? (
        <ConfirmModal
          open
          danger
          title={`Delete ${pendingDelete.name}? Only works if no invoices or payments use it.`}
          confirmLabel="Delete"
          onConfirm={() => void handleDelete()}
          onCancel={() => setPendingDelete(null)}
        />
      ) : null}
    </div>
  );
}
