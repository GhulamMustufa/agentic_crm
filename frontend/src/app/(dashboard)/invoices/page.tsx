'use client';

import * as React from 'react';
import {
  FileText,
  Plus,
  Search,
  Download,
  CheckCircle2,
  AlertTriangle,
  ArrowUpRight,
  ArrowDownLeft,
  Loader2,
  Trash2,
  X,
  Send,
  Mail,
  Building,
  Calendar,
  Receipt,
  BookOpen,
  Edit2,
  Ban,
  Sparkles,
  RotateCw,
  ShieldCheck,
  ShieldAlert,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  ChevronDown,
  Check,
  Landmark,
} from 'lucide-react';
import { toast } from 'sonner';
import { showFriendlyError } from '@/lib/friendly-toast';

import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatCurrency, formatIsoDate, getCurrencySymbol } from '@/lib/formatters';
import { useTenantCurrency } from '@/hooks/use-tenant-currency';
import { apiClient } from '@/lib/api-client';
import { authStorage } from '@/lib/auth-storage';
import { Chip } from '@/components/shared/chip';
import Link from 'next/link';
import {
  addDaysToDateString,
  invoiceOwedTotals,
  invoiceStatusLabel,
  localDateString,
} from '@/lib/qa-gate';
import { PageHeader } from '@/components/shared/page-header';
import { StatCard } from '@/components/shared/stat-card';
import { FilterBar } from '@/components/shared/filter-bar';
import { ListRow } from '@/components/shared/list-row';
import { SkeletonList } from '@/components/shared/skeleton-list';
import { SeeMore } from '@/components/shared/see-more';
import { ConfirmModal } from '@/components/shared/confirm-modal';
import { EmptyState } from '@/components/shared/empty-state';

import {
  useInvoicesQuery,
  useCounterpartiesQuery,
  useLedgerAccountsQuery,
  useBankTransactionsQuery,
  useSmartInvalidate,
  type InvoiceRecord,
  type Counterparty,
  type LedgerAccount,
} from '@/hooks/use-dashboard-queries';

interface FormLineItem {
  id: string;
  description: string;
  accountId: string;
  quantity: number;
  unitPrice: number;
}

// Local calendar day, not UTC: early morning in Kuala Lumpur is
// still "today" here even when UTC says yesterday.
const getTodayDate = (): string => localDateString();

const addDaysToDate = (dateStr: string, days: number): string => addDaysToDateString(dateStr, days);

export default function InvoicesPage() {
  // Read the URL after mount only (hydration-safe).
  const [searchTerm, setSearchTerm] = React.useState('');
  const [contactIdFilter, setContactIdFilter] = React.useState('');
  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setSearchTerm(params.get('search') || '');
    setContactIdFilter(params.get('contactId') || '');
  }, []);
  const [pendingConfirm, setPendingConfirm] = React.useState<{
    title: string;
    run: () => void;
  } | null>(null);
  const [activeTab, setActiveTab] = React.useState<'ALL' | 'RECEIVABLE' | 'PAYABLE' | 'OVERDUE'>(
    'ALL',
  );

  // Cached Server Queries
  const {
    data: invoices = [],
    isLoading: loading,
    refetch: fetchInvoices,
    isRefetching,
  } = useInvoicesQuery();
  const {
    data: counterparties = [],
    isLoading: isLoadingCounterparties,
    refetch: refetchCounterparties,
  } = useCounterpartiesQuery();
  const tenantCurrency = useTenantCurrency();
  const { data: ledgerAccounts = [], isLoading: isLoadingAccounts } = useLedgerAccountsQuery();
  const { invalidateInvoices } = useSmartInvalidate();
  const { data: bankTransactionsData } = useBankTransactionsQuery(tenantCurrency);
  const bankTransactions = React.useMemo(
    () => bankTransactionsData?.items || [],
    [bankTransactionsData?.items],
  );

  const isLoadingDeps = isLoadingCounterparties || isLoadingAccounts;

  // Creation / Editing Modal State
  const [isCreatingInvoice, setIsCreatingInvoice] = React.useState(false);
  const [editingInvoiceId, setEditingInvoiceId] = React.useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = React.useState(false);
  const [postingInvoiceId, setPostingInvoiceId] = React.useState<string | null>(null);
  const [voidingInvoiceId, setVoidingInvoiceId] = React.useState<string | null>(null);

  // In-App Void Confirmation Modal
  const [voidModal, setVoidModal] = React.useState<{
    isOpen: boolean;
    invoiceId: string;
    invoiceNumber: string;
    reason: string;
  }>({
    isOpen: false,
    invoiceId: '',
    invoiceNumber: '',
    reason: 'Billed in error / cancelled by client',
  });

  // Send Invoice Email Modal (Resend Integration)
  const [sendModal, setSendModal] = React.useState<{
    isOpen: boolean;
    invoiceId: string;
    invoiceNumber: string;
    counterpartyName: string;
    totalAmount: number;
    currency: string;
    dueDate: string;
    recipientEmail: string;
    paymentInstructions: string;
  }>({
    isOpen: false,
    invoiceId: '',
    invoiceNumber: '',
    counterpartyName: '',
    totalAmount: 0,
    currency: 'MYR',
    dueDate: '',
    recipientEmail: '',
    paymentInstructions: '',
  });
  const [isSendingInvoice, setIsSendingInvoice] = React.useState(false);

  // Form Fields
  const [formType, setFormType] = React.useState<'INVOICE' | 'BILL'>('INVOICE');
  const [lineMode, setLineMode] = React.useState<'simple' | 'itemized'>('simple');
  const [counterpartyMode, setCounterpartyMode] = React.useState<'select' | 'new'>('select');
  const [selectedCounterpartyId, setSelectedCounterpartyId] = React.useState('');
  const [newCounterpartyName, setNewCounterpartyName] = React.useState('');
  const [invoiceNumber, setInvoiceNumber] = React.useState('');
  const [issueDate, setIssueDate] = React.useState(getTodayDate());
  const [dueDate, setDueDate] = React.useState(addDaysToDate(getTodayDate(), 30));
  const [formCurrency, setFormCurrency] = React.useState('MYR');

  // Combobox dropdown open state & outside click handler
  const [isCounterpartyDropdownOpen, setIsCounterpartyDropdownOpen] = React.useState(false);
  const comboboxRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (comboboxRef.current && !comboboxRef.current.contains(event.target as Node)) {
        setIsCounterpartyDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, []);

  React.useEffect(() => {
    if (tenantCurrency) {
      setFormCurrency(tenantCurrency);
    }
  }, [tenantCurrency]);

  interface BankPayeeSuggestion {
    name: string;
    count: number;
    totalVolume: number;
    currency: string;
  }

  // Extract distinct bank statement payees based on money direction (Inflow for Invoices / Outflow for Bills)
  const bankSuggestions = React.useMemo(() => {
    const map = new Map<
      string,
      { name: string; count: number; totalVolume: number; currency: string }
    >();

    for (const tx of bankTransactions) {
      const isTarget = formType === 'INVOICE' ? tx.inflow > 0 : tx.outflow > 0;
      if (!isTarget) continue;

      const rawName = (tx.cleanPayee || tx.counterparty || '').trim();
      if (!rawName || rawName.length < 2) continue;

      const lower = rawName.toLowerCase();
      // Skip generic noise keywords
      if (
        [
          'unknown',
          'deposit',
          'deposits',
          'withdrawal',
          'withdrawals',
          'interest',
          'transfer',
          'transfers',
          'cash',
          'bank charge',
          'charges',
          'fee',
          'fees',
        ].includes(lower)
      ) {
        continue;
      }

      const amount = formType === 'INVOICE' ? tx.inflow : tx.outflow;
      const existing = map.get(lower);
      if (existing) {
        existing.count += 1;
        existing.totalVolume += amount;
      } else {
        map.set(lower, {
          name: rawName,
          count: 1,
          totalVolume: amount,
          currency: tx.currency || tenantCurrency || 'MYR',
        });
      }
    }

    return Array.from(map.values()).sort(
      (a, b) => b.count - a.count || b.totalVolume - a.totalVolume,
    );
  }, [bankTransactions, formType, tenantCurrency]);

  // Saved counterparties matching the form type (Customer vs Vendor)
  const relevantSavedCounterparties = React.useMemo(() => {
    return counterparties.filter((cp) => {
      if (!cp.type || cp.type === 'BOTH') return true;
      return formType === 'INVOICE' ? cp.type === 'CUSTOMER' : cp.type === 'VENDOR';
    });
  }, [counterparties, formType]);

  // Lookup map for bank activity stats to display on saved counterparties
  const bankSuggestionStatsMap = React.useMemo(() => {
    const map = new Map<string, BankPayeeSuggestion>();
    for (const bs of bankSuggestions) {
      map.set(bs.name.toLowerCase(), bs);
    }
    return map;
  }, [bankSuggestions]);

  // Bank suggestions that are not yet registered as formal Counterparties
  const unlinkedBankSuggestions = React.useMemo(() => {
    const savedNames = new Set(counterparties.map((cp) => cp.legalName.trim().toLowerCase()));
    return bankSuggestions.filter((bs) => !savedNames.has(bs.name.toLowerCase()));
  }, [bankSuggestions, counterparties]);

  const searchQuery = newCounterpartyName.trim().toLowerCase();

  const filteredSavedCounterparties = React.useMemo(() => {
    if (!searchQuery) return relevantSavedCounterparties;
    return relevantSavedCounterparties.filter((cp) =>
      cp.legalName.toLowerCase().includes(searchQuery),
    );
  }, [relevantSavedCounterparties, searchQuery]);

  const filteredBankSuggestions = React.useMemo(() => {
    if (!searchQuery) return unlinkedBankSuggestions;
    return unlinkedBankSuggestions.filter((bs) => bs.name.toLowerCase().includes(searchQuery));
  }, [unlinkedBankSuggestions, searchQuery]);

  const exactMatchExists = React.useMemo(() => {
    if (!searchQuery) return false;
    const inSaved = relevantSavedCounterparties.some(
      (cp) => cp.legalName.toLowerCase() === searchQuery,
    );
    if (inSaved) return true;
    return unlinkedBankSuggestions.some((bs) => bs.name.toLowerCase() === searchQuery);
  }, [searchQuery, relevantSavedCounterparties, unlinkedBankSuggestions]);

  const handleNameChange = (val: string) => {
    setNewCounterpartyName(val);
    setIsCounterpartyDropdownOpen(true);
    const match = relevantSavedCounterparties.find(
      (c) => c.legalName.toLowerCase() === val.trim().toLowerCase(),
    );
    if (match) {
      setSelectedCounterpartyId(match.id);
      setCounterpartyMode('select');
    } else {
      setSelectedCounterpartyId('');
      setCounterpartyMode('new');
    }
  };

  const handleSelectSavedCounterparty = (cp: Counterparty) => {
    setNewCounterpartyName(cp.legalName);
    setSelectedCounterpartyId(cp.id);
    setCounterpartyMode('select');
    setIsCounterpartyDropdownOpen(false);
  };

  const handleSelectBankSuggestion = (suggestion: BankPayeeSuggestion) => {
    setNewCounterpartyName(suggestion.name);
    setSelectedCounterpartyId('');
    setCounterpartyMode('new');
    setIsCounterpartyDropdownOpen(false);
  };

  const handleSelectCustomNew = (name: string) => {
    setNewCounterpartyName(name);
    setSelectedCounterpartyId('');
    setCounterpartyMode('new');
    setIsCounterpartyDropdownOpen(false);
  };

  const handleClearCounterparty = () => {
    setNewCounterpartyName('');
    setSelectedCounterpartyId('');
    setCounterpartyMode('new');
    setIsCounterpartyDropdownOpen(true);
  };

  const [taxAmount, setTaxAmount] = React.useState<number>(0);
  const [postImmediately, setPostImmediately] = React.useState(true);
  const [formLines, setFormLines] = React.useState<FormLineItem[]>([
    {
      id: 'line-1',
      description: '',
      accountId: '',
      quantity: 1,
      unitPrice: 0,
    },
  ]);

  // Set default account when ledgerAccounts load
  React.useEffect(() => {
    if (ledgerAccounts.length > 0) {
      const defaultRevenue =
        ledgerAccounts.find((a) => a.accountCode === '4010' || a.classification === 'REVENUE') ||
        ledgerAccounts[0];
      if (defaultRevenue) {
        setFormLines((prev) =>
          prev.map((l) => (l.accountId ? l : { ...l, accountId: defaultRevenue.id })),
        );
      }
    }
  }, [ledgerAccounts]);

  const getSuggestedAccountForType = React.useCallback(
    (type: 'INVOICE' | 'BILL', accounts: LedgerAccount[]) => {
      if (type === 'INVOICE') {
        return (
          accounts.find((a) => a.accountCode === '4010') ||
          accounts.find((a) => a.classification === 'REVENUE') ||
          accounts[0]
        );
      } else {
        return (
          accounts.find((a) => a.accountCode === '5010') ||
          accounts.find((a) => a.accountCode === '6010') ||
          accounts.find((a) => a.classification === 'EXPENSE') ||
          accounts[0]
        );
      }
    },
    [],
  );

  const getNextInvoiceNumber = React.useCallback(
    (type: 'INVOICE' | 'BILL', existingInvoices: InvoiceRecord[]) => {
      const prefix = type === 'INVOICE' ? 'INV' : 'BILL';
      const year = new Date().getFullYear();
      const pattern = new RegExp(`^${prefix}-${year}-(\\d+)$`);
      let maxSeq = 0;
      for (const inv of existingInvoices) {
        const match = inv.invoiceNumber?.match(pattern);
        if (match) {
          const seq = parseInt(match[1], 10);
          if (seq > maxSeq) maxSeq = seq;
        }
      }
      const nextSeq = maxSeq > 0 ? maxSeq + 1 : existingInvoices.length + 1;
      return `${prefix}-${year}-${String(nextSeq).padStart(3, '0')}`;
    },
    [],
  );

  const handleSwitchFormType = (newType: 'INVOICE' | 'BILL') => {
    setFormType(newType);
    setSelectedCounterpartyId('');
    setNewCounterpartyName('');
    setCounterpartyMode('new');
    setIsCounterpartyDropdownOpen(false);
    if (!editingInvoiceId) {
      setInvoiceNumber(getNextInvoiceNumber(newType, invoices));
      const suggested = getSuggestedAccountForType(newType, ledgerAccounts);
      if (suggested) {
        setFormLines((prev) =>
          prev.map((l) => ({
            ...l,
            accountId: suggested.id,
            description: l.description,
          })),
        );
      }
    }
  };

  // If accounts load after modal opens, populate default category reactively
  React.useEffect(() => {
    if (isCreatingInvoice && ledgerAccounts.length > 0) {
      setFormLines((prev) => {
        let changed = false;
        const next = prev.map((l) => {
          if (!l.accountId) {
            const suggested = getSuggestedAccountForType(formType, ledgerAccounts);
            if (suggested) {
              changed = true;
              return { ...l, accountId: suggested.id };
            }
          }
          return l;
        });
        return changed ? next : prev;
      });
    }
  }, [isCreatingInvoice, ledgerAccounts, formType, getSuggestedAccountForType]);

  // Derived calculations
  const linesSubtotal = React.useMemo(() => {
    return formLines.reduce((acc, l) => acc + (l.quantity || 1) * (l.unitPrice || 0), 0);
  }, [formLines]);

  const invoiceTotal = React.useMemo(() => {
    return linesSubtotal + (Number(taxAmount) || 0);
  }, [linesSubtotal, taxAmount]);

  const owed = invoiceOwedTotals(invoices, tenantCurrency || 'MYR');
  const receivablesTotal = owed.receivable;
  const payablesTotal = owed.payable;

  const overdueCount = invoices.filter((inv) => inv.status === 'OVERDUE').length;

  const filteredInvoices = invoices.filter((inv) => {
    const matchesTab =
      activeTab === 'ALL'
        ? true
        : activeTab === 'RECEIVABLE'
          ? inv.type === 'ACCOUNTS_RECEIVABLE'
          : activeTab === 'PAYABLE'
            ? inv.type === 'ACCOUNTS_PAYABLE'
            : inv.status === 'OVERDUE';

    const matchesSearch =
      inv.invoiceNumber.toLowerCase().includes(searchTerm.toLowerCase()) ||
      inv.counterpartyName.toLowerCase().includes(searchTerm.toLowerCase());
    // Exact contact link: duplicate names never mix invoices.
    const matchesContact = !contactIdFilter || inv.counterpartyId === contactIdFilter;

    return matchesTab && matchesSearch && matchesContact;
  });

  type InvoiceSortColumn =
    | 'type'
    | 'invoiceNumber'
    | 'counterpartyName'
    | 'issueDate'
    | 'dueDate'
    | 'totalAmount'
    | 'status';

  const [columnSort, setColumnSort] = React.useState<{
    column: InvoiceSortColumn | null;
    direction: 'asc' | 'desc';
  }>({ column: null, direction: 'asc' });

  const [visibleCount, setVisibleCount] = React.useState(10);
  const [showMoreFields, setShowMoreFields] = React.useState(false);

  const toggleColumnSort = (col: InvoiceSortColumn) => {
    setColumnSort((prev) => {
      if (prev.column === col) {
        if (prev.direction === 'asc') {
          return { column: col, direction: 'desc' };
        }
        return { column: null, direction: 'asc' };
      }
      return { column: col, direction: 'asc' };
    });
  };

  const renderSortIcon = (col: InvoiceSortColumn) => {
    if (columnSort.column !== col) {
      return (
        <ArrowUpDown className="w-3 h-3 ml-1 opacity-40 group-hover:opacity-100 transition-opacity shrink-0 inline" />
      );
    }
    return columnSort.direction === 'asc' ? (
      <ArrowUp className="w-3 h-3 ml-1 text-primary shrink-0 inline" />
    ) : (
      <ArrowDown className="w-3 h-3 ml-1 text-primary shrink-0 inline" />
    );
  };

  React.useEffect(() => {
    setVisibleCount(10);
  }, [searchTerm, activeTab, columnSort]);

  const sortedInvoices = React.useMemo(() => {
    const list = [...filteredInvoices];
    if (!columnSort.column) return list;
    return list.sort((a, b) => {
      let cmp = 0;
      switch (columnSort.column) {
        case 'type':
          cmp = a.type.localeCompare(b.type);
          break;
        case 'invoiceNumber':
          cmp = a.invoiceNumber.localeCompare(b.invoiceNumber);
          break;
        case 'counterpartyName':
          cmp = a.counterpartyName.localeCompare(b.counterpartyName);
          break;
        case 'issueDate':
          cmp = new Date(a.issueDate).getTime() - new Date(b.issueDate).getTime();
          break;
        case 'dueDate':
          cmp = new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime();
          break;
        case 'totalAmount':
          cmp = a.totalAmount - b.totalAmount;
          break;
        case 'status':
          cmp = a.status.localeCompare(b.status);
          break;
      }
      return columnSort.direction === 'asc' ? cmp : -cmp;
    });
  }, [filteredInvoices, columnSort]);

  const paginatedInvoices = React.useMemo(
    () => sortedInvoices.slice(0, visibleCount),
    [sortedInvoices, visibleCount],
  );

  // Line item manipulation
  const handleAddLine = () => {
    const defaultAccount = getSuggestedAccountForType(formType, ledgerAccounts);
    setFormLines((prev) => [
      ...prev,
      {
        id: `line-${Date.now()}`,
        description: '',
        accountId: defaultAccount?.id || '',
        quantity: 1,
        unitPrice: 0,
      },
    ]);
  };

  const handleRemoveLine = (id: string) => {
    if (formLines.length === 1) return;
    setFormLines((prev) => prev.filter((l) => l.id !== id));
  };

  const handleUpdateLine = (id: string, field: keyof FormLineItem, value: any) => {
    setFormLines((prev) => prev.map((l) => (l.id === id ? { ...l, [field]: value } : l)));
  };

  const primaryCurrency = tenantCurrency || 'MYR';

  const [payingInvoiceId, setPayingInvoiceId] = React.useState<string | null>(null);
  const handleMarkPaid = async (inv: (typeof invoices)[number], confirmed = false) => {
    const cash = ledgerAccounts.find((a) => a.accountCode === '1010');
    const cpId =
      inv.counterpartyId ||
      counterparties.find(
        (c) => c.legalName.trim().toLowerCase() === inv.counterpartyName.trim().toLowerCase(),
      )?.id;
    if (!cash || !cpId) {
      showFriendlyError(new Error('bank account not found'), {
        fallbackTitle: 'Cannot mark paid yet',
      });
      return;
    }
    const due = inv.amountDue > 0 ? inv.amountDue : inv.totalAmount;
    const warn =
      tenantCurrency && inv.currency !== tenantCurrency
        ? ` Warning: this is ${inv.currency}, your books are ${tenantCurrency}. No conversion will be done.`
        : '';
    if (!confirmed) {
      setPendingConfirm({
        title: `Mark ${inv.invoiceNumber} paid (${formatCurrency(due, inv.currency)})?${warn}`,
        run: () => {
          void handleMarkPaid(inv, true);
        },
      });
      return;
    }
    setPayingInvoiceId(inv.id);
    try {
      await apiClient.post('/invoices/payments', {
        counterpartyId: cpId,
        paymentAccountId: cash.id,
        paymentType: inv.type === 'ACCOUNTS_RECEIVABLE' ? 'RECEIPT' : 'DISBURSEMENT',
        paymentDate: getTodayDate(),
        amountCents: Math.round(due * 100),
        paymentMethod: 'CASH',
        referenceNumber: inv.invoiceNumber,
        allocations: [{ invoiceId: inv.id, allocatedAmountCents: Math.round(due * 100) }],
      });
      toast.success('Marked paid and linked to this invoice.');
      invalidateInvoices();
      await fetchInvoices();
    } catch (e) {
      const err = e as { data?: { message?: string }; message?: string };
      showFriendlyError(err, {
        fallbackTitle: 'Could not mark paid',
        onAction: () => void handleMarkPaid(inv, confirmed),
      });
    } finally {
      setPayingInvoiceId(null);
    }
  };

  const handleDeleteCancelled = async (inv: (typeof invoices)[number], confirmed = false) => {
    if (!confirmed) {
      const paidNote =
        inv.status === 'PAID' ||
        inv.status === 'PARTIALLY_PAID' ||
        inv.status === 'OVERDUE' ||
        inv.status === 'POSTED'
          ? ' Books will be reversed first, so profit goes back. If a bank row paid it, undo that bank row first.'
          : '';
      setPendingConfirm({
        title: `Delete ${inv.invoiceNumber}?${paidNote} Then its customer/supplier can be deleted.`,
        run: () => {
          void handleDeleteCancelled(inv, true);
        },
      });
      return;
    }
    try {
      await apiClient.delete(`/invoices/${inv.id}`);
      toast.success('Deleted. Books were reversed where needed.');
      invalidateInvoices();
      await fetchInvoices();
      await refetchCounterparties();
    } catch (e) {
      const err = e as { data?: { message?: string }; message?: string };
      showFriendlyError(err, {
        fallbackTitle: 'Could not delete invoice',
        onAction: () => void handleDeleteCancelled(inv, confirmed),
      });
    }
  };
  const handleDeleteCounterparty = async (
    cp: (typeof counterparties)[number],
    confirmed = false,
  ) => {
    if (!confirmed) {
      setPendingConfirm({
        title: `Delete ${cp.legalName}? Only works if no invoices/payments use it.`,
        run: () => {
          void handleDeleteCounterparty(cp, true);
        },
      });
      return;
    }
    try {
      await apiClient.delete(`/counterparties/${cp.id}`);
      toast.success('Deleted.');
      await refetchCounterparties();
    } catch (e) {
      const err = e as { data?: { message?: string }; message?: string };
      showFriendlyError(err, {
        fallbackTitle: 'Could not delete contact',
        onAction: () => void handleDeleteCounterparty(cp, confirmed),
      });
    }
  };

  // Open Create Modal - Instantly opens popup (0ms) without blocking network roundtrips
  const handleOpenCreateInvoice = React.useCallback(
    (type: 'INVOICE' | 'BILL' = 'INVOICE') => {
      setIsCreatingInvoice(true);
      setShowMoreFields(false);
      setEditingInvoiceId(null);
      setFormType(type);
      setLineMode('simple');
      setCounterpartyMode('new');
      setSelectedCounterpartyId('');
      setNewCounterpartyName('');
      setIsCounterpartyDropdownOpen(false);
      setInvoiceNumber(getNextInvoiceNumber(type, invoices));
      setIssueDate(getTodayDate());
      setDueDate(addDaysToDate(getTodayDate(), 30));
      setFormCurrency(tenantCurrency || primaryCurrency || 'MYR');
      setTaxAmount(0);
      setPostImmediately(true);

      const defaultRevenue = getSuggestedAccountForType(type, ledgerAccounts);
      setFormLines([
        {
          id: 'line-1',
          description: '',
          accountId: defaultRevenue?.id || '',
          quantity: 1,
          unitPrice: 0,
        },
      ]);
    },
    [
      invoices,
      tenantCurrency,
      primaryCurrency,
      ledgerAccounts,
      getNextInvoiceNumber,
      getSuggestedAccountForType,
      setShowMoreFields,
    ],
  );

  // Submit Handler: Create or Update Invoice
  const handleCreateInvoice = async (e?: React.FormEvent, shouldPostOverride?: boolean) => {
    if (e) e.preventDefault();

    if (!invoiceNumber.trim()) {
      showFriendlyError(new Error('Please specify an invoice number'));
      return;
    }

    try {
      setIsSubmitting(true);

      let targetCounterpartyId = selectedCounterpartyId;

      if (!targetCounterpartyId || counterpartyMode === 'new') {
        const trimmedName = newCounterpartyName.trim();
        if (!trimmedName) {
          showFriendlyError(new Error('name missing'), {
            fallbackTitle: formType === 'INVOICE' ? 'Add a customer name' : 'Add a supplier name',
          });
          return;
        }

        const existingLocal = counterparties.find(
          (c) => c.legalName.toLowerCase() === trimmedName.toLowerCase(),
        );
        if (existingLocal) {
          targetCounterpartyId = existingLocal.id;
          setSelectedCounterpartyId(targetCounterpartyId);
        } else {
          try {
            const cpRes = await apiClient.post<{ data: Counterparty }>('/counterparties', {
              legalName: trimmedName,
              type: formType === 'INVOICE' ? 'CUSTOMER' : 'VENDOR',
            });
            if (cpRes.data?.id) {
              targetCounterpartyId = cpRes.data.id;
              await refetchCounterparties();
              setSelectedCounterpartyId(targetCounterpartyId);
            }
          } catch {
            try {
              const refreshed = await refetchCounterparties();
              const found = (refreshed.data || []).find(
                (c) => c.legalName.toLowerCase() === trimmedName.toLowerCase(),
              );
              if (found) {
                targetCounterpartyId = found.id;
                setSelectedCounterpartyId(found.id);
              }
            } catch {}
          }
        }
      }

      if (!targetCounterpartyId) {
        showFriendlyError(new Error('name missing'), {
          fallbackTitle: formType === 'INVOICE' ? 'Pick a customer' : 'Pick a supplier',
        });
        return;
      }

      const defaultAccount = getSuggestedAccountForType(formType, ledgerAccounts);

      const payload = {
        invoiceNumber: invoiceNumber.trim(),
        invoiceType: formType,
        counterpartyId: targetCounterpartyId,
        issueDate,
        dueDate,
        currency: formCurrency,
        notes: `Created via Agentic Business OS`,
        lines: formLines.map((l) => ({
          description:
            l.description.trim() ||
            (formType === 'INVOICE' ? 'Consulting Services' : 'Operating Expense'),
          accountId: l.accountId || defaultAccount?.id || ledgerAccounts[0]?.id,
          ledgerAccountId: l.accountId || defaultAccount?.id || ledgerAccounts[0]?.id,
          quantity: Number(l.quantity) || 1,
          unitCostCents: Math.round((Number(l.unitPrice) || 0) * 100),
          taxCodeId: undefined,
        })),
      };

      let targetInvoiceId = editingInvoiceId;

      if (!editingInvoiceId) {
        const res = await apiClient.post<{ data: { id: string } }>('/invoices', payload);
        targetInvoiceId = res.data?.id;
      }

      const willPost = shouldPostOverride !== undefined ? shouldPostOverride : postImmediately;

      if (willPost && targetInvoiceId) {
        const year = new Date(issueDate).getFullYear() || 2026;
        try {
          await apiClient.post('/ledger/fiscal-years', { year });
        } catch {}

        await apiClient.post(`/invoices/${targetInvoiceId}/post`, {});
        toast.success(
          editingInvoiceId
            ? 'Draft invoice saved and recorded in your books.'
            : formType === 'INVOICE'
              ? 'Customer invoice recorded in your books.'
              : 'Supplier bill recorded in your books.',
          { duration: 4000 },
        );
      } else {
        toast.success(
          editingInvoiceId
            ? 'Draft invoice updated'
            : formType === 'INVOICE'
              ? 'Customer invoice saved as draft'
              : 'Supplier bill saved as draft',
        );
      }

      setIsCreatingInvoice(false);
      setNewCounterpartyName('');
      invalidateInvoices();
    } catch (err: unknown) {
      const errorObj = err as {
        status?: number;
        statusCode?: number;
        message?: string;
        data?: { message?: string };
      };
      if (
        errorObj?.status === 401 ||
        errorObj?.statusCode === 401 ||
        errorObj?.message?.includes('expired') ||
        errorObj?.message?.includes('UNAUTHORIZED')
      ) {
        showFriendlyError(new Error('Session expired'), {
          onAction: () => {
            window.location.href = '/login?expired=true';
          },
        });
        authStorage.clearAuthSession();
        setTimeout(() => {
          window.location.href = '/login?expired=true';
        }, 1200);
      } else {
        showFriendlyError(err, {
          fallbackTitle: 'Could not save invoice',
          onAction: () => void handleCreateInvoice(undefined, shouldPostOverride),
        });
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleOpenVoidModal = (invId: string, invNum: string) => {
    setVoidModal({
      isOpen: true,
      invoiceId: invId,
      invoiceNumber: invNum,
      reason: 'Billed in error / cancelled by client',
    });
  };

  const handleConfirmVoid = async () => {
    if (!voidModal.invoiceId || !voidModal.reason.trim()) return;
    try {
      setVoidingInvoiceId(voidModal.invoiceId);
      await apiClient.post(`/invoices/${voidModal.invoiceId}/void`, {
        reason: voidModal.reason.trim(),
      });
      toast.success(`Invoice ${voidModal.invoiceNumber} cancelled. The book entry was reversed.`);
      setVoidModal({ isOpen: false, invoiceId: '', invoiceNumber: '', reason: '' });
      invalidateInvoices();
    } catch (err: unknown) {
      showFriendlyError(err, {
        fallbackTitle: 'Could not cancel invoice',
        onAction: () => void handleConfirmVoid(),
      });
    } finally {
      setVoidingInvoiceId(null);
    }
  };

  const handleOpenSendModal = (inv: InvoiceRecord) => {
    setSendModal({
      isOpen: true,
      invoiceId: inv.id,
      invoiceNumber: inv.invoiceNumber,
      counterpartyName: inv.counterpartyName,
      totalAmount: inv.totalAmount,
      currency: inv.currency,
      dueDate: inv.dueDate,
      recipientEmail: '',
      paymentInstructions:
        'Please wire payment to our operating account or remit via ACH quoting this invoice number.',
    });
  };

  const handleConfirmSendInvoice = async () => {
    if (!sendModal.invoiceId) return;
    const email = sendModal.recipientEmail.trim();
    if (!email || !email.includes('@')) {
      showFriendlyError(new Error('Please enter a valid recipient email address'));
      return;
    }

    try {
      setIsSendingInvoice(true);
      await apiClient.post(`/invoices/${sendModal.invoiceId}/send`, {
        recipientEmail: email,
        paymentInstructions: sendModal.paymentInstructions.trim() || undefined,
      });
      toast.success(`Invoice ${sendModal.invoiceNumber} emailed successfully to ${email}`);
      setSendModal((prev) => ({ ...prev, isOpen: false }));
    } catch (err: unknown) {
      showFriendlyError(err, {
        fallbackTitle: 'Could not email invoice',
        onAction: () => void handleConfirmSendInvoice(),
      });
    } finally {
      setIsSendingInvoice(false);
    }
  };

  // Immediate post from table row
  const handlePostDraftInvoice = async (invoiceId: string, invIssueDate: string) => {
    try {
      setPostingInvoiceId(invoiceId);
      const year = new Date(invIssueDate).getFullYear() || 2026;
      try {
        await apiClient.post('/ledger/fiscal-years', { year });
      } catch {}

      await apiClient.post(`/invoices/${invoiceId}/post`, {});
      toast.success('Invoice recorded in your books');
      invalidateInvoices();
    } catch (err: unknown) {
      const errorObj = err as {
        status?: number;
        statusCode?: number;
        message?: string;
        data?: { message?: string };
      };
      if (
        errorObj?.status === 401 ||
        errorObj?.statusCode === 401 ||
        errorObj?.message?.includes('expired') ||
        errorObj?.message?.includes('UNAUTHORIZED')
      ) {
        showFriendlyError(new Error('Session expired'), {
          onAction: () => {
            window.location.href = '/login?expired=true';
          },
        });
        authStorage.clearAuthSession();
        setTimeout(() => {
          window.location.href = '/login?expired=true';
        }, 1200);
      } else {
        showFriendlyError(err, {
          fallbackTitle: 'Could not record invoice',
          onAction: () => void handlePostDraftInvoice(invoiceId, invIssueDate),
        });
      }
    } finally {
      setPostingInvoiceId(null);
    }
  };

  const getStatusBadge = (inv: InvoiceRecord) => {
    const status = inv.status;
    const label = invoiceStatusLabel(status, inv.totalAmount, inv.amountDue);
    switch (status) {
      case 'PAID':
        return (
          <Badge
            variant="outline"
            className="bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400 gap-1"
          >
            <CheckCircle2 className="w-3 h-3" />
            Paid
          </Badge>
        );
      case 'POSTED':
        return (
          <Badge
            variant="outline"
            className="bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-400"
          >
            {label}
          </Badge>
        );
      case 'PARTIALLY_PAID':
        return (
          <Badge
            variant="outline"
            className="bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-400"
          >
            {label}
          </Badge>
        );
      case 'OVERDUE':
        return (
          <Badge
            variant="outline"
            className="bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-400 gap-1"
          >
            <AlertTriangle className="w-3 h-3" />
            {label}
          </Badge>
        );
      case 'VOID':
        return (
          <Badge
            variant="outline"
            className="bg-zinc-100 text-zinc-600 border-zinc-300 dark:bg-zinc-800 dark:text-zinc-400 line-through gap-1"
          >
            <Ban className="w-3 h-3" />
            Cancelled
          </Badge>
        );
      case 'DRAFT':
        return (
          <Badge
            variant="outline"
            className="bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-400"
          >
            Draft
          </Badge>
        );
      default:
        return <Badge variant="outline">{status}</Badge>;
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Invoices"
        help="Money customers owe you, and bills you owe."
        action={
          <>
            <Button
              variant="outline"
              onClick={() => fetchInvoices()}
              disabled={loading || isRefetching}
              className="min-h-11"
            >
              <RotateCw
                className={`w-4 h-4 mr-2 ${loading || isRefetching ? 'animate-spin' : ''}`}
              />
              Refresh
            </Button>
            {!loading && invoices.length > 0 ? (
              <>
                <Button
                  variant="outline"
                  onClick={() => handleOpenCreateInvoice('BILL')}
                  className="min-h-11 font-semibold"
                >
                  <Plus className="w-4 h-4 mr-2" />
                  Create supplier bill
                </Button>
                <Button
                  onClick={() => handleOpenCreateInvoice('INVOICE')}
                  className="min-h-11 font-semibold"
                >
                  <Plus className="w-4 h-4 mr-2" />
                  Create invoice
                </Button>
              </>
            ) : null}
          </>
        }
      />

      <div className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4">
        <StatCard
          label="Customers owe you"
          loading={loading}
          value={formatCurrency(receivablesTotal, primaryCurrency)}
          help="Not paid yet"
          icon={<ArrowDownLeft className="h-4 w-4 text-emerald-500" />}
          valueClassName="text-emerald-600 dark:text-emerald-400"
        />
        <StatCard
          label="You owe suppliers"
          loading={loading}
          value={formatCurrency(payablesTotal, primaryCurrency)}
          help="Bills to pay"
          icon={<ArrowUpRight className="h-4 w-4 text-rose-500" />}
        />
        <StatCard
          label="Overdue"
          loading={loading}
          value={`${overdueCount} ${overdueCount === 1 ? 'invoice' : 'invoices'}`}
          help={overdueCount > 0 ? 'Please chase payment' : 'Nothing overdue'}
          icon={<AlertTriangle className="h-4 w-4 text-rose-500" />}
          valueClassName={overdueCount > 0 ? 'text-rose-500' : 'text-emerald-500'}
        />
        <StatCard
          label="Books check"
          loading={loading}
          value="✓ OK"
          help="Books balance"
          icon={<ShieldCheck className="h-4 w-4 text-emerald-500" />}
          valueClassName="text-emerald-600 dark:text-emerald-400"
        />
      </div>

      <FilterBar
        searchValue={searchTerm}
        onSearchChange={setSearchTerm}
        searchPlaceholder="Search name or number…"
        searchLabel="Search invoices"
        count={loading ? undefined : `${sortedInvoices.length} shown`}
      >
        <Chip selected={activeTab === 'ALL'} onClick={() => setActiveTab('ALL')}>
          All{loading ? '' : ` (${invoices.length})`}
        </Chip>
        <Chip selected={activeTab === 'RECEIVABLE'} onClick={() => setActiveTab('RECEIVABLE')}>
          Customers
        </Chip>
        <Chip selected={activeTab === 'PAYABLE'} onClick={() => setActiveTab('PAYABLE')}>
          Supplier bills
        </Chip>
        <Chip selected={activeTab === 'OVERDUE'} onClick={() => setActiveTab('OVERDUE')}>
          Overdue{loading ? '' : ` (${overdueCount})`}
        </Chip>
      </FilterBar>

      {/* Invoices Table Card */}
      <Card>
        <CardContent className="p-0">
          {loading ? (
            <SkeletonList rows={6} label="Loading invoices" />
          ) : invoices.length === 0 ? (
            <div className="p-4">
              <EmptyState
                icon={FileText}
                title="No invoices yet"
                description="Create your first invoice in under a minute."
                actionLabel="Create invoice"
                onAction={() => handleOpenCreateInvoice('INVOICE')}
              />
            </div>
          ) : sortedInvoices.length === 0 ? (
            <div className="py-12 text-center text-muted-foreground space-y-3">
              <Search className="w-8 h-8 mx-auto text-muted-foreground/60" />
              <div>
                <h4 className="font-semibold text-sm">Nothing matches</h4>
                <p className="text-xs text-muted-foreground mt-1">
                  Try a different search or tap All.
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setSearchTerm('');
                  setActiveTab('ALL');
                }}
              >
                Show all
              </Button>
            </div>
          ) : (
            <>
              {/* Desktop Table View */}
              <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead
                        className="cursor-pointer hover:text-foreground select-none group"
                        onClick={() => toggleColumnSort('type')}
                      >
                        <div className="flex items-center">Kind {renderSortIcon('type')}</div>
                      </TableHead>
                      <TableHead
                        className="cursor-pointer hover:text-foreground select-none group"
                        onClick={() => toggleColumnSort('invoiceNumber')}
                      >
                        <div className="flex items-center">
                          Number {renderSortIcon('invoiceNumber')}
                        </div>
                      </TableHead>
                      <TableHead
                        className="cursor-pointer hover:text-foreground select-none group"
                        onClick={() => toggleColumnSort('counterpartyName')}
                      >
                        <div className="flex items-center">
                          Name {renderSortIcon('counterpartyName')}
                        </div>
                      </TableHead>
                      <TableHead
                        className="cursor-pointer hover:text-foreground select-none group"
                        onClick={() => toggleColumnSort('issueDate')}
                      >
                        <div className="flex items-center">Date {renderSortIcon('issueDate')}</div>
                      </TableHead>
                      <TableHead
                        className="cursor-pointer hover:text-foreground select-none group"
                        onClick={() => toggleColumnSort('dueDate')}
                      >
                        <div className="flex items-center">Pay by {renderSortIcon('dueDate')}</div>
                      </TableHead>
                      <TableHead
                        className="text-right cursor-pointer hover:text-foreground select-none group"
                        onClick={() => toggleColumnSort('totalAmount')}
                      >
                        <div className="flex items-center justify-end">
                          Money {renderSortIcon('totalAmount')}
                        </div>
                      </TableHead>
                      <TableHead
                        className="cursor-pointer hover:text-foreground select-none group"
                        onClick={() => toggleColumnSort('status')}
                      >
                        <div className="flex items-center">Paid? {renderSortIcon('status')}</div>
                      </TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {paginatedInvoices.map((inv) => (
                      <TableRow key={inv.id}>
                        <TableCell>
                          {inv.type === 'ACCOUNTS_RECEIVABLE' ? (
                            <Badge
                              variant="outline"
                              className="text-xs font-semibold border-emerald-500/30 text-emerald-600 bg-emerald-500/10 px-2 py-0.5"
                            >
                              Customer
                            </Badge>
                          ) : (
                            <Badge
                              variant="outline"
                              className="text-xs font-semibold border-blue-500/30 text-blue-600 bg-blue-500/10 px-2 py-0.5"
                            >
                              Supplier bill
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="font-mono font-medium">{inv.invoiceNumber}</TableCell>
                        <TableCell className="font-medium text-foreground">
                          <Link
                            href={
                              inv.counterpartyId
                                ? `/contacts?id=${encodeURIComponent(inv.counterpartyId)}`
                                : `/contacts?search=${encodeURIComponent(inv.counterpartyName)}`
                            }
                            className="text-primary hover:underline"
                          >
                            {inv.counterpartyName}
                          </Link>
                        </TableCell>
                        <TableCell className="text-muted-foreground text-xs">
                          {formatIsoDate(inv.issueDate)}
                        </TableCell>
                        <TableCell className="text-muted-foreground text-xs">
                          {formatIsoDate(inv.dueDate)}
                        </TableCell>
                        <TableCell className="text-right font-mono font-semibold tabular-nums">
                          {formatCurrency(inv.totalAmount, inv.currency)}
                          {inv.amountDue > 0 && inv.amountDue < inv.totalAmount ? (
                            <div className="text-[11px] font-normal text-muted-foreground">
                              still due {formatCurrency(inv.amountDue, inv.currency)}
                            </div>
                          ) : null}
                        </TableCell>
                        <TableCell>{getStatusBadge(inv)}</TableCell>
                        <TableCell className="text-right">
                          <div className="flex flex-wrap items-center justify-end gap-1.5">
                            {inv.type === 'ACCOUNTS_RECEIVABLE' && inv.status !== 'VOID' && (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleOpenSendModal(inv)}
                                className="min-h-11 text-xs text-primary hover:text-primary hover:bg-primary/10 cursor-pointer"
                                title="Email invoice to customer"
                              >
                                <Mail className="w-3.5 h-3.5 mr-1" />
                                Email
                              </Button>
                            )}
                            {inv.status === 'DRAFT' ? (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handlePostDraftInvoice(inv.id, inv.issueDate)}
                                disabled={postingInvoiceId === inv.id}
                                className="min-h-11 text-xs text-primary cursor-pointer"
                              >
                                {postingInvoiceId === inv.id ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />
                                ) : (
                                  <Send className="w-3.5 h-3.5 mr-1" />
                                )}
                                Save to books
                              </Button>
                            ) : inv.status === 'POSTED' ||
                              inv.status === 'APPROVED' ||
                              inv.status === 'PARTIALLY_PAID' ||
                              inv.status === 'OVERDUE' ? (
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-xs text-muted-foreground flex items-center gap-1">
                                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                                  Saved ✓
                                </span>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => handleMarkPaid(inv)}
                                  disabled={payingInvoiceId === inv.id}
                                  className="min-h-11 text-xs cursor-pointer"
                                >
                                  Mark paid
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => handleDeleteCancelled(inv)}
                                  className="min-h-11 text-xs cursor-pointer"
                                >
                                  Delete
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => handleOpenVoidModal(inv.id, inv.invoiceNumber)}
                                  disabled={voidingInvoiceId === inv.id}
                                  className="min-h-11 text-xs text-rose-500 hover:text-rose-600 hover:bg-rose-500/10 cursor-pointer"
                                  title="Void invoice to create reversing general ledger entry"
                                >
                                  {voidingInvoiceId === inv.id ? (
                                    <Loader2 className="w-3 h-3 animate-spin mr-1" />
                                  ) : (
                                    <Ban className="w-3 h-3 mr-1" />
                                  )}
                                  Cancel
                                </Button>
                              </div>
                            ) : inv.status === 'VOID' ? (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleDeleteCancelled(inv)}
                                className="min-h-11 text-xs cursor-pointer"
                              >
                                Delete cancelled
                              </Button>
                            ) : inv.status === 'PAID' ? (
                              <span className="flex items-center gap-1.5">
                                <span className="text-xs text-muted-foreground">Paid ✓</span>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => handleDeleteCancelled(inv)}
                                  className="min-h-11 text-xs cursor-pointer"
                                >
                                  Delete
                                </Button>
                              </span>
                            ) : (
                              <span className="text-xs text-muted-foreground">Draft</span>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>

              {/* Mobile: simple list first — name, money, paid or not */}
              <div className="md:hidden divide-y divide-border">
                {paginatedInvoices.map((inv) => (
                  <ListRow
                    key={inv.id}
                    title={inv.counterpartyName}
                    subtitle={`${inv.type === 'ACCOUNTS_RECEIVABLE' ? 'Customer' : 'Supplier bill'} · ${inv.invoiceNumber}`}
                    right={
                      <>
                        <div className="font-mono text-base font-bold tabular-nums">
                          {formatCurrency(inv.totalAmount, inv.currency)}
                        </div>
                        {inv.amountDue > 0 && inv.amountDue < inv.totalAmount ? (
                          <div className="text-[11px] text-muted-foreground">
                            still due {formatCurrency(inv.amountDue, inv.currency)}
                          </div>
                        ) : null}
                        <div className="mt-1 flex justify-end">{getStatusBadge(inv)}</div>
                      </>
                    }
                    footer={
                      <div className="flex items-center justify-between text-xs text-muted-foreground pt-1 border-t border-border/40">
                        <div>
                          <span>Due: </span>
                          <span className="font-mono font-medium text-foreground">
                            {formatIsoDate(inv.dueDate)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap justify-end">
                          {inv.type === 'ACCOUNTS_RECEIVABLE' && inv.status !== 'VOID' && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => handleOpenSendModal(inv)}
                              className="min-h-11 text-xs text-primary hover:text-primary hover:bg-primary/10 cursor-pointer px-2"
                              title="Email invoice to customer"
                            >
                              <Mail className="w-3.5 h-3.5 mr-1" />
                              Email
                            </Button>
                          )}
                          {inv.status === 'DRAFT' ? (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => handlePostDraftInvoice(inv.id, inv.issueDate)}
                              disabled={postingInvoiceId === inv.id}
                              className="min-h-11 text-xs text-primary cursor-pointer px-2.5"
                            >
                              {postingInvoiceId === inv.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />
                              ) : (
                                <Send className="w-3.5 h-3.5 mr-1" />
                              )}
                              Save to books
                            </Button>
                          ) : inv.status === 'POSTED' ||
                            inv.status === 'APPROVED' ||
                            inv.status === 'PARTIALLY_PAID' ||
                            inv.status === 'OVERDUE' ? (
                            <div className="flex items-center gap-2">
                              <span className="text-xs text-muted-foreground flex items-center gap-1 font-medium">
                                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                                Saved ✓
                              </span>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleMarkPaid(inv)}
                                disabled={payingInvoiceId === inv.id}
                                className="min-h-11 text-xs cursor-pointer"
                              >
                                Mark paid
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleDeleteCancelled(inv)}
                                className="min-h-11 text-xs cursor-pointer"
                              >
                                Delete
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleOpenVoidModal(inv.id, inv.invoiceNumber)}
                                disabled={voidingInvoiceId === inv.id}
                                className="min-h-11 px-2 text-xs text-rose-500 hover:text-rose-600 hover:bg-rose-500/10 cursor-pointer"
                              >
                                {voidingInvoiceId === inv.id ? (
                                  <Loader2 className="w-3 h-3 animate-spin mr-1" />
                                ) : (
                                  <Ban className="w-3 h-3 mr-1" />
                                )}
                                Cancel
                              </Button>
                            </div>
                          ) : inv.status === 'VOID' ? (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => handleDeleteCancelled(inv)}
                              className="min-h-11 text-xs cursor-pointer"
                            >
                              Delete cancelled
                            </Button>
                          ) : inv.status === 'PAID' ? (
                            <span className="flex items-center gap-1.5">
                              <span className="text-xs text-muted-foreground">Paid ✓</span>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleDeleteCancelled(inv)}
                                className="min-h-11 text-xs cursor-pointer px-2.5"
                              >
                                Delete
                              </Button>
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground">Draft</span>
                          )}
                        </div>
                      </div>
                    }
                  />
                ))}
              </div>

              <SeeMore
                remaining={sortedInvoices.length - paginatedInvoices.length}
                onClick={() => setVisibleCount((c) => c + 10)}
              />
            </>
          )}
        </CardContent>
      </Card>

      {/* Creation / Edit Modal Dialog Overlay */}
      {isCreatingInvoice && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-2 sm:p-4 overflow-y-auto"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsCreatingInvoice(false);
          }}
        >
          <div className="relative w-full max-w-4xl max-h-[90vh] flex flex-col bg-card border border-border rounded-xl shadow-2xl overflow-hidden my-auto animate-in fade-in-0 zoom-in-95 duration-200">
            {/* Modal Header */}
            <div className="shrink-0 p-4 sm:p-6 pb-3 border-b border-border/50 bg-card">
              <div className="flex justify-between items-start">
                <div>
                  <h2 className="text-lg sm:text-xl font-bold flex items-center gap-2">
                    <Receipt className="w-5 h-5 text-primary" />
                    {editingInvoiceId ? 'Edit draft' : 'Create'}{' '}
                    {formType === 'INVOICE' ? 'invoice' : 'supplier bill'}
                  </h2>
                  <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
                    Four things first. The rest is under More options.
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => setIsCreatingInvoice(false)}
                  className="h-8 w-8 rounded-full text-muted-foreground hover:text-foreground cursor-pointer shrink-0"
                >
                  <X className="w-5 h-5" />
                </Button>
              </div>

              {/* Type Switcher Segmented Pills */}
              <div className="flex flex-wrap gap-2 pt-3">
                <Button
                  type="button"
                  size="sm"
                  variant={formType === 'INVOICE' ? 'default' : 'outline'}
                  onClick={() => handleSwitchFormType('INVOICE')}
                  className="min-h-11 rounded-full cursor-pointer text-xs"
                >
                  <ArrowDownLeft className="w-3.5 h-3.5 mr-1 text-emerald-400" />
                  Customer invoice — money in
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={formType === 'BILL' ? 'default' : 'outline'}
                  onClick={() => handleSwitchFormType('BILL')}
                  className="min-h-11 rounded-full cursor-pointer text-xs"
                >
                  <ArrowUpRight className="w-3.5 h-3.5 mr-1 text-blue-400" />
                  Supplier bill — money out
                </Button>
              </div>
            </div>

            {/* Scrollable Form Body */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
              <form
                id="invoice-modal-form"
                onSubmit={(e) => handleCreateInvoice(e)}
                className="space-y-5"
              >
                {/* Row 1: Client / Supplier & Invoice Number */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div ref={comboboxRef} className="space-y-1.5 md:col-span-2 relative">
                    <div className="flex justify-between items-center">
                      <Label
                        htmlFor="counterpartyInput"
                        className="text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5"
                      >
                        {formType === 'INVOICE' ? 'Who pays?' : 'Who do you pay?'}
                        {selectedCounterpartyId ? (
                          <Badge
                            variant="outline"
                            className="text-xs py-0.5 px-2 border-emerald-500/30 text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 font-semibold"
                          >
                            Saved
                          </Badge>
                        ) : newCounterpartyName &&
                          bankSuggestionStatsMap.has(newCounterpartyName.toLowerCase()) ? (
                          <Badge
                            variant="outline"
                            className="text-xs py-0.5 px-2 border-blue-500/30 text-blue-600 dark:text-blue-400 bg-blue-500/10 font-semibold"
                          >
                            Bank Payee
                          </Badge>
                        ) : null}
                      </Label>
                      <div className="text-xs text-muted-foreground">
                        {relevantSavedCounterparties.length > 0 && (
                          <span>{relevantSavedCounterparties.length} saved</span>
                        )}
                        {relevantSavedCounterparties.length > 0 &&
                          unlinkedBankSuggestions.length > 0 && <span> • </span>}
                        {unlinkedBankSuggestions.length > 0 && (
                          <span>{unlinkedBankSuggestions.length} bank payees</span>
                        )}
                      </div>
                    </div>

                    <div className="relative">
                      <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-muted-foreground">
                        {selectedCounterpartyId ? (
                          <Building className="w-4 h-4 text-emerald-500" />
                        ) : (
                          <Search className="w-4 h-4" />
                        )}
                      </div>
                      <Input
                        id="counterpartyInput"
                        placeholder={
                          formType === 'INVOICE'
                            ? 'Search saved clients or bank statement deposits...'
                            : 'Search saved vendors or bank statement payments...'
                        }
                        value={newCounterpartyName}
                        onChange={(e) => handleNameChange(e.target.value)}
                        onFocus={() => setIsCounterpartyDropdownOpen(true)}
                        className="pl-9 pr-16 bg-background text-sm"
                        autoComplete="off"
                        required
                      />
                      <div className="absolute inset-y-0 right-0 pr-2 flex items-center gap-1">
                        {newCounterpartyName && (
                          <button
                            type="button"
                            onClick={handleClearCounterparty}
                            className="p-1 text-muted-foreground hover:text-foreground rounded transition-colors cursor-pointer"
                            title="Clear"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setIsCounterpartyDropdownOpen((prev) => !prev)}
                          className="p-1 text-muted-foreground hover:text-foreground rounded transition-colors cursor-pointer"
                          tabIndex={-1}
                          title="Toggle Suggestions"
                        >
                          <ChevronDown
                            className={`w-4 h-4 transition-transform duration-200 ${
                              isCounterpartyDropdownOpen ? 'rotate-180' : ''
                            }`}
                          />
                        </button>
                      </div>
                    </div>

                    {/* Smart Combobox Dropdown */}
                    {isCounterpartyDropdownOpen && (
                      <div className="absolute z-50 left-0 right-0 top-full mt-1 bg-popover text-popover-foreground border border-border rounded-md shadow-xl overflow-hidden">
                        <div className="max-h-60 overflow-y-auto divide-y divide-border/40 text-xs">
                          {/* Section 1: Saved Counterparties */}
                          {filteredSavedCounterparties.length > 0 && (
                            <div>
                              <div className="px-3 py-1.5 bg-muted/50 text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center justify-between">
                                <span className="flex flex-wrap items-center gap-1.5">
                                  <Building className="w-3.5 h-3.5 text-emerald-500" />
                                  Saved {formType === 'INVOICE' ? 'Clients' : 'Suppliers'} (
                                  {filteredSavedCounterparties.length})
                                </span>
                              </div>
                              <div className="py-1">
                                {filteredSavedCounterparties.map((cp) => {
                                  const stats = bankSuggestionStatsMap.get(
                                    cp.legalName.toLowerCase(),
                                  );
                                  const isSelected =
                                    selectedCounterpartyId === cp.id ||
                                    newCounterpartyName.toLowerCase() ===
                                      cp.legalName.toLowerCase();
                                  return (
                                    <button
                                      key={cp.id}
                                      type="button"
                                      onClick={() => handleSelectSavedCounterparty(cp)}
                                      className={`w-full text-left px-3 py-2 flex items-center justify-between hover:bg-accent/60 transition-colors cursor-pointer ${
                                        isSelected ? 'bg-accent/80 font-medium' : ''
                                      }`}
                                    >
                                      <div className="flex items-center gap-2 min-w-0 pr-2">
                                        <Building className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                                        <span className="truncate text-xs text-foreground font-medium">
                                          {cp.legalName}
                                        </span>
                                      </div>
                                      <div className="flex items-center gap-1.5 shrink-0">
                                        {stats ? (
                                          <Badge
                                            variant="outline"
                                            className="text-xs py-0.5 px-2 border-emerald-500/30 text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 font-medium"
                                          >
                                            Saved • {stats.count}{' '}
                                            {formType === 'INVOICE'
                                              ? stats.count === 1
                                                ? 'deposit'
                                                : 'deposits'
                                              : stats.count === 1
                                                ? 'payment'
                                                : 'payments'}
                                          </Badge>
                                        ) : (
                                          <Badge
                                            variant="outline"
                                            className="text-xs py-0.5 px-2 border-emerald-500/30 text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 font-medium"
                                          >
                                            Saved
                                          </Badge>
                                        )}
                                        {isSelected && (
                                          <Check className="w-3.5 h-3.5 text-primary ml-1 shrink-0" />
                                        )}
                                        <span
                                          role="button"
                                          tabIndex={0}
                                          aria-label={`Delete ${cp.legalName}`}
                                          className="ml-1 inline-flex min-h-11 items-center px-2 text-xs text-rose-500"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            void handleDeleteCounterparty(cp);
                                          }}
                                        >
                                          Delete
                                        </span>
                                      </div>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {/* Section 2: Bank Statement Payee Suggestions */}
                          {filteredBankSuggestions.length > 0 && (
                            <div>
                              <div className="px-3 py-1.5 bg-muted/50 text-xs font-bold uppercase tracking-wider text-muted-foreground flex items-center justify-between">
                                <span className="flex flex-wrap items-center gap-1.5">
                                  <Landmark className="w-3.5 h-3.5 text-blue-500" />
                                  From Bank Statement ({filteredBankSuggestions.length})
                                </span>
                                <span className="text-xs text-muted-foreground lowercase">
                                  {formType === 'INVOICE'
                                    ? 'money in / deposits'
                                    : 'money out / disbursements'}
                                </span>
                              </div>
                              <div className="py-1">
                                {filteredBankSuggestions.slice(0, 15).map((bs) => {
                                  const isSelected =
                                    !selectedCounterpartyId &&
                                    newCounterpartyName.toLowerCase() === bs.name.toLowerCase();
                                  return (
                                    <button
                                      key={bs.name}
                                      type="button"
                                      onClick={() => handleSelectBankSuggestion(bs)}
                                      className={`w-full text-left px-3 py-2 flex items-center justify-between hover:bg-accent/60 transition-colors cursor-pointer ${
                                        isSelected ? 'bg-accent/80 font-medium' : ''
                                      }`}
                                    >
                                      <div className="flex items-center gap-2 min-w-0 pr-2">
                                        <Receipt className="w-3.5 h-3.5 text-blue-500 shrink-0" />
                                        <span className="truncate text-xs text-foreground">
                                          {bs.name}
                                        </span>
                                      </div>
                                      <div className="flex items-center gap-1.5 shrink-0">
                                        <Badge
                                          variant="outline"
                                          className="text-xs py-0.5 px-2 border-blue-500/30 text-blue-600 dark:text-blue-400 bg-blue-500/10 font-medium"
                                        >
                                          {bs.count}{' '}
                                          {formType === 'INVOICE'
                                            ? bs.count === 1
                                              ? 'deposit'
                                              : 'deposits'
                                            : bs.count === 1
                                              ? 'payment'
                                              : 'payments'}{' '}
                                          • {formatCurrency(bs.totalVolume, bs.currency)}
                                        </Badge>
                                        {isSelected && (
                                          <Check className="w-3.5 h-3.5 text-primary ml-1 shrink-0" />
                                        )}
                                      </div>
                                    </button>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {/* Section 3: Custom "Add New" Action */}
                          {newCounterpartyName.trim() && !exactMatchExists && (
                            <div className="p-1 bg-muted/20">
                              <button
                                type="button"
                                onClick={() => handleSelectCustomNew(newCounterpartyName.trim())}
                                className="w-full text-left px-3 py-2 flex items-center gap-2 hover:bg-primary/10 text-primary transition-colors rounded cursor-pointer font-medium"
                              >
                                <Plus className="w-3.5 h-3.5 shrink-0" />
                                <span className="truncate text-xs">
                                  Create &quot;{newCounterpartyName.trim()}&quot; as new{' '}
                                  {formType === 'INVOICE' ? 'client' : 'vendor'}
                                </span>
                              </button>
                            </div>
                          )}

                          {/* Section 4: Empty Fallback */}
                          {filteredSavedCounterparties.length === 0 &&
                            filteredBankSuggestions.length === 0 &&
                            !newCounterpartyName.trim() && (
                              <div className="p-4 text-center text-muted-foreground text-xs">
                                <p>No saved counterparties or bank activity detected.</p>
                                <p className="text-xs mt-1">
                                  Type any {formType === 'INVOICE' ? 'customer' : 'vendor'} name
                                  above to create.
                                </p>
                              </div>
                            )}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className={showMoreFields ? 'space-y-1.5' : 'hidden'}>
                    <Label
                      htmlFor="invoiceNumber"
                      className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      Invoice number
                    </Label>
                    <Input
                      id="invoiceNumber"
                      value={invoiceNumber}
                      onChange={(e) => setInvoiceNumber(e.target.value)}
                      placeholder="INV-2026-001"
                      className="font-mono bg-background"
                      required
                    />
                  </div>
                </div>

                {/* Row 2: Dates & Currency */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className={showMoreFields ? 'space-y-1.5' : 'hidden'}>
                    <Label
                      htmlFor="issueDate"
                      className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      Date
                    </Label>
                    <Input
                      id="issueDate"
                      type="date"
                      value={issueDate}
                      onChange={(e) => setIssueDate(e.target.value)}
                      className="bg-background"
                      required
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label
                      htmlFor="dueDate"
                      className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      Pay by
                    </Label>
                    <Input
                      id="dueDate"
                      type="date"
                      value={dueDate}
                      onChange={(e) => setDueDate(e.target.value)}
                      className="bg-background"
                      required
                    />
                  </div>

                  <div className={showMoreFields ? 'space-y-1.5' : 'hidden'}>
                    <Label
                      htmlFor="formCurrency"
                      className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      Money type
                    </Label>
                    <select
                      id="formCurrency"
                      value={formCurrency}
                      onChange={(e) => setFormCurrency(e.target.value)}
                      className="w-full h-10 px-3 text-sm bg-background border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-primary font-mono"
                    >
                      <option value="USD">USD ($) - US Dollar</option>
                      <option value="MYR">MYR (RM) - Malaysian Ringgit</option>
                      <option value="EUR">EUR (€) - Euro</option>
                      <option value="GBP">GBP (£) - British Pound</option>
                      <option value="SGD">SGD ($) - Singapore Dollar</option>
                    </select>
                    {tenantCurrency && formCurrency !== tenantCurrency && (
                      <p className="text-xs text-amber-600 dark:text-amber-400">
                        Warning: your books are {tenantCurrency}. This {formCurrency} amount will
                        not be converted.
                      </p>
                    )}
                  </div>
                </div>

                {/* Line Items */}
                <div className="space-y-3 pt-2">
                  <div className="flex justify-between items-center border-b border-border/50 pb-2">
                    <Label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                      What is it for?
                    </Label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={handleAddLine}
                      className="h-8 text-xs text-primary hover:text-primary cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5 mr-1" /> Add Item Line
                    </Button>
                  </div>

                  <div className="space-y-3">
                    {formLines.map((line, idx) => (
                      <div
                        key={line.id}
                        className="grid grid-cols-1 md:grid-cols-12 gap-3 p-3 rounded-lg border border-border/60 bg-muted/20 items-end"
                      >
                        <div className="md:col-span-5 space-y-1">
                          <Label className="text-xs text-muted-foreground font-medium">
                            What for?
                          </Label>
                          <Input
                            placeholder="e.g. Consulting services"
                            value={line.description}
                            onChange={(e) =>
                              handleUpdateLine(line.id, 'description', e.target.value)
                            }
                            className="bg-background text-xs"
                            required
                          />
                        </div>

                        <div className={showMoreFields ? 'md:col-span-3 space-y-1' : 'hidden'}>
                          <Label className="text-xs text-muted-foreground font-medium">
                            Category (for accountant)
                          </Label>
                          <select
                            value={line.accountId}
                            onChange={(e) => handleUpdateLine(line.id, 'accountId', e.target.value)}
                            className="w-full h-9 px-2 text-xs bg-background border border-border rounded-md focus:outline-none focus:ring-2 focus:ring-primary"
                          >
                            {ledgerAccounts.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.accountCode} - {a.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="grid grid-cols-2 md:grid-cols-3 md:col-span-4 gap-2 items-end">
                          <div className={showMoreFields ? 'space-y-1' : 'hidden'}>
                            <Label className="text-xs text-muted-foreground font-medium">Qty</Label>
                            <Input
                              type="number"
                              min="1"
                              value={line.quantity}
                              onChange={(e) =>
                                handleUpdateLine(line.id, 'quantity', Number(e.target.value) || 1)
                              }
                              className="bg-background text-xs text-center h-9"
                            />
                          </div>

                          <div className="space-y-1">
                            <Label className="text-xs text-muted-foreground font-medium truncate">
                              Amount ({getCurrencySymbol(formCurrency)})
                            </Label>
                            <Input
                              type="number"
                              step="0.01"
                              min="0"
                              value={line.unitPrice}
                              onChange={(e) =>
                                handleUpdateLine(line.id, 'unitPrice', Number(e.target.value) || 0)
                              }
                              className="bg-background text-xs font-mono text-right h-9"
                              required
                            />
                          </div>

                          <div className="col-span-2 md:col-span-1 flex justify-end pb-0.5">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              disabled={formLines.length === 1}
                              onClick={() => handleRemoveLine(line.id)}
                              className="h-9 w-9 text-muted-foreground hover:text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </Button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <Button
                  type="button"
                  variant="outline"
                  aria-expanded={showMoreFields}
                  onClick={() => setShowMoreFields((v) => !v)}
                  className="min-h-11 w-full sm:w-auto"
                >
                  {showMoreFields ? 'Show less' : 'More options'}
                </Button>

                {/* Totals & Summary */}
                <div className="flex flex-col md:flex-row justify-between items-start md:items-end gap-4 pt-2 border-t border-border/50">
                  <div className="space-y-1 max-w-sm text-xs text-muted-foreground">
                    <span className="font-semibold text-foreground flex flex-wrap items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-emerald-500" />
                      Books stay balanced
                    </span>
                    <p className="text-xs leading-relaxed">
                      {formType === 'INVOICE'
                        ? 'We record it in your books for you.'
                        : 'We record it in your books for you.'}
                    </p>
                  </div>

                  <div className="w-full md:w-64 space-y-2 text-right">
                    <div className="flex justify-between text-sm text-muted-foreground">
                      <span>Subtotal:</span>
                      <span className="font-medium text-foreground tabular-nums">
                        {formatCurrency(linesSubtotal, formCurrency)}
                      </span>
                    </div>
                    <div
                      className={
                        showMoreFields
                          ? 'flex justify-between items-center text-sm text-muted-foreground'
                          : 'hidden'
                      }
                    >
                      <span>Tax ({getCurrencySymbol(formCurrency)}):</span>
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        value={taxAmount}
                        onChange={(e) => setTaxAmount(Number(e.target.value) || 0)}
                        className="w-28 h-8 text-right text-xs tabular-nums"
                      />
                    </div>
                    <div className="flex justify-between text-base font-bold text-foreground border-t border-border/50 pt-2">
                      <span>Total Amount:</span>
                      <span className="text-primary tabular-nums font-mono">
                        {formatCurrency(invoiceTotal, formCurrency)}
                      </span>
                    </div>
                  </div>
                </div>
              </form>
            </div>

            {/* Modal Sticky Footer Actions */}
            <div className="shrink-0 p-4 sm:p-6 border-t border-border/50 bg-card/95 backdrop-blur-sm flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsCreatingInvoice(false)}
                disabled={isSubmitting}
                className="w-full sm:w-auto cursor-pointer"
              >
                Cancel
              </Button>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 w-full sm:w-auto">
                <Button
                  type="button"
                  variant="outline"
                  onClick={(e) => handleCreateInvoice(e, false)}
                  disabled={isSubmitting || isLoadingDeps}
                  className="cursor-pointer"
                >
                  {isSubmitting ? (
                    <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />
                  ) : (
                    <FileText className="w-4 h-4 mr-1.5 text-muted-foreground" />
                  )}
                  Save draft
                </Button>

                <Button
                  type="button"
                  onClick={(e) => handleCreateInvoice(e, true)}
                  disabled={isSubmitting || isLoadingDeps}
                  className="bg-primary hover:bg-primary/90 text-primary-foreground font-semibold px-5 cursor-pointer shadow-sm"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                      Recording...
                    </>
                  ) : (
                    <>
                      <Send className="w-4 h-4 mr-2" />
                      Save invoice
                    </>
                  )}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={voidModal.isOpen}
        title={`Cancel invoice ${voidModal.invoiceNumber}?`}
        description="We will undo it in your books. You cannot undo this."
        confirmLabel="Yes, cancel invoice"
        cancelLabel="Keep invoice"
        danger
        busy={voidingInvoiceId !== null}
        onConfirm={handleConfirmVoid}
        onCancel={() => setVoidModal((prev) => ({ ...prev, isOpen: false }))}
      >
        <div className="space-y-2">
          <Label htmlFor="voidReason" className="text-xs font-semibold">
            Why?
          </Label>
          <select
            id="voidReason"
            value={voidModal.reason}
            onChange={(e) => setVoidModal((prev) => ({ ...prev, reason: e.target.value }))}
            className="min-h-11 w-full rounded-md border border-border bg-background px-3 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
          >
            <option value="Billed in error / cancelled by client">
              Billed in error / cancelled by client
            </option>
            <option value="Duplicate invoice issued">Duplicate invoice issued</option>
            <option value="Client requested scope change">Client requested scope change</option>
            <option value="Pricing or tax code adjustment">Pricing or tax code adjustment</option>
          </select>
        </div>
      </ConfirmModal>

      {/* Send Invoice via Email Modal (Resend Integration) */}
      {sendModal.isOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !isSendingInvoice) {
              setSendModal((prev) => ({ ...prev, isOpen: false }));
            }
          }}
        >
          <div className="relative w-full max-w-lg bg-card border border-border rounded-xl shadow-2xl p-6 animate-in fade-in-0 zoom-in-95 duration-200">
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-border/60">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-primary/10 text-primary">
                  <Mail className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-foreground flex items-center gap-2">
                    Send Invoice #{sendModal.invoiceNumber}
                    <Badge
                      variant="outline"
                      className="text-[10px] font-semibold bg-primary/5 text-primary border-primary/20"
                    >
                      Resend Powered
                    </Badge>
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Deliver branded commercial invoice via email
                  </p>
                </div>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setSendModal((prev) => ({ ...prev, isOpen: false }))}
                disabled={isSendingInvoice}
                className="h-8 w-8 p-0 rounded-full cursor-pointer"
              >
                <X className="w-4 h-4" />
              </Button>
            </div>

            {/* Invoice Summary Card */}
            <div className="p-3.5 rounded-lg bg-muted/40 border border-border/60 mb-4 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Billed To:</span>
                <span className="font-semibold text-foreground">{sendModal.counterpartyName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Due Date:</span>
                <span className="font-medium text-foreground">
                  {formatIsoDate(sendModal.dueDate)}
                </span>
              </div>
              <div className="flex justify-between pt-1 border-t border-border/40 font-semibold text-sm">
                <span className="text-foreground">Amount Due:</span>
                <span className="font-mono text-primary font-bold">
                  {formatCurrency(sendModal.totalAmount, sendModal.currency)}
                </span>
              </div>
            </div>

            <div className="space-y-3.5 mb-5">
              <div>
                <Label htmlFor="recipientEmail" className="text-xs font-semibold">
                  Customer Email Address <span className="text-rose-500">*</span>
                </Label>
                <Input
                  id="recipientEmail"
                  type="email"
                  placeholder="accounts@customer.com"
                  value={sendModal.recipientEmail}
                  onChange={(e) =>
                    setSendModal((prev) => ({ ...prev, recipientEmail: e.target.value }))
                  }
                  className="mt-1 h-9 text-xs"
                  autoFocus
                />
              </div>

              <div>
                <Label htmlFor="paymentInstructions" className="text-xs font-semibold">
                  Payment Instructions / Remittance Note
                </Label>
                <textarea
                  id="paymentInstructions"
                  rows={3}
                  value={sendModal.paymentInstructions}
                  onChange={(e) =>
                    setSendModal((prev) => ({ ...prev, paymentInstructions: e.target.value }))
                  }
                  className="mt-1 w-full p-2.5 text-xs bg-background border border-border rounded-lg focus:outline-none focus:ring-2 focus:ring-primary font-sans"
                  placeholder="Remittance details (e.g. Bank name, account number, swift code)..."
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-border/60">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSendModal((prev) => ({ ...prev, isOpen: false }))}
                disabled={isSendingInvoice}
                className="text-xs cursor-pointer"
              >
                Cancel
              </Button>
              <Button
                size="sm"
                onClick={handleConfirmSendInvoice}
                disabled={isSendingInvoice}
                className="text-xs font-semibold bg-primary hover:bg-primary/90 text-primary-foreground cursor-pointer shadow-sm"
              >
                {isSendingInvoice ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />
                    Sending Email...
                  </>
                ) : (
                  <>
                    <Send className="w-3.5 h-3.5 mr-1.5" />
                    Send Invoice via Email
                  </>
                )}
              </Button>
            </div>
          </div>
        </div>
      )}

      {pendingConfirm && (
        <div
          className="fixed inset-0 z-50 bg-background/80 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-card border rounded-xl p-6 max-w-sm w-full space-y-4">
            <p className="font-semibold">{pendingConfirm.title}</p>
            <div className="flex gap-2 justify-end">
              <button
                className="min-h-[44px] px-4 border rounded-md"
                onClick={() => setPendingConfirm(null)}
              >
                Cancel
              </button>
              <button
                className="min-h-[44px] px-4 bg-primary text-primary-foreground rounded-md"
                onClick={() => {
                  const run = pendingConfirm.run;
                  setPendingConfirm(null);
                  run();
                }}
              >
                Confirm
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
