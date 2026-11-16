"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  CURRENT_FILTER,
  MEMBERSHIP_STATES,
  PAYMENT_FILTERS,
} from "@/lib/enums";
import type { Plan } from "@/lib/plans";

type Filters = { q: string; state: string; plan: string; paid: string };

const ANY = "all";

/** Every state filter, in alphabetical order. */
const STATE_OPTIONS = Object.entries({
  [CURRENT_FILTER]: "Ενεργές & Προγραμματισμένες",
  ...MEMBERSHIP_STATES,
}).sort(([, a], [, b]) => a.localeCompare(b, "el"));

const STATE_ITEMS = {
  [ANY]: "Κατάσταση",
  ...Object.fromEntries(STATE_OPTIONS),
};

const PAID_ITEMS = { [ANY]: "Πληρωμή", ...PAYMENT_FILTERS };

function toQuery(f: Filters): string {
  const params = new URLSearchParams();
  if (f.q) params.set("q", f.q);
  if (f.state && f.state !== CURRENT_FILTER) params.set("state", f.state);
  if (f.plan) params.set("plan", f.plan);
  if (f.paid) params.set("paid", f.paid);
  return params.toString();
}

export function MembershipsToolbar({
  q,
  state,
  plan,
  paid,
  plans,
}: Filters & { plans: Plan[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const [isPending, startTransition] = useTransition();

  const [filters, setFilters] = useState<Filters>({ q, state, plan, paid });
  const debounce = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(debounce.current), []);

  // Takes the URL's filters when it changes to something this toolbar did not send.
  const url = toQuery({ q, state, plan, paid });
  const [seen, setSeen] = useState(url);
  const [sent, setSent] = useState(url);
  if (url !== seen) {
    setSeen(url);
    if (url !== sent) {
      setSent(url);
      setFilters({ q, state, plan, paid });
    }
  }

  const planItems = {
    [ANY]: "Πακέτο",
    ...Object.fromEntries(plans.map((p) => [p.id, p.name])),
  };

  function navigate(next: Filters) {
    const query = toQuery(next);
    setSent(query);
    startTransition(() =>
      router.replace(query ? `${pathname}?${query}` : pathname),
    );
  }

  function setSearch(value: string) {
    const next = { ...filters, q: value };
    setFilters(next);
    clearTimeout(debounce.current);
    debounce.current = setTimeout(() => navigate(next), 300);
  }

  function setChoice(change: Partial<Filters>) {
    const next = { ...filters, ...change };
    setFilters(next);
    clearTimeout(debounce.current);
    navigate(next);
  }

  // The default Active & Scheduled view would hide unpaid rows, so a payment choice lifts it.
  function setPaid(value: string) {
    const lift = value && filters.state === CURRENT_FILTER;
    setChoice(lift ? { paid: value, state: ANY } : { paid: value });
  }

  function reset() {
    const none = { q: "", state: CURRENT_FILTER, plan: "", paid: "" };
    clearTimeout(debounce.current);
    setFilters(none);
    navigate(none);
  }

  const hasFilters = Boolean(
    filters.q ||
      filters.plan ||
      filters.paid ||
      filters.state !== CURRENT_FILTER,
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Συνδρομές</h1>
        <div className="flex gap-2">
          <Button variant="outline" onClick={reset} disabled={!hasFilters}>
            Καθαρισμός φίλτρων
          </Button>
          <Link href="/memberships/create" className={buttonVariants()}>
            Νέα συνδρομή
          </Link>
        </div>
      </div>

      <div
        className="flex flex-wrap gap-3"
        data-pending={isPending ? "" : undefined}
      >
        <Input
          value={filters.q}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Αναζήτηση ονόματος ή email"
          aria-label="Αναζήτηση συνδρομών"
          className="min-w-56 flex-1"
        />
        <Select
          items={PAID_ITEMS}
          value={filters.paid || ANY}
          onValueChange={(value) => setPaid(value === ANY ? "" : String(value))}
        >
          <SelectTrigger className="w-52" aria-label="Φίλτρο πληρωμής">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>Όλες οι πληρωμές</SelectItem>
            {Object.entries(PAYMENT_FILTERS).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          items={planItems}
          value={filters.plan || ANY}
          onValueChange={(value) =>
            setChoice({ plan: value === ANY ? "" : String(value) })
          }
        >
          <SelectTrigger className="w-40" aria-label="Φίλτρο πακέτου">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>Όλα τα πακέτα</SelectItem>
            {plans.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          items={STATE_ITEMS}
          value={filters.state}
          onValueChange={(value) => setChoice({ state: String(value) })}
        >
          <SelectTrigger className="w-64" aria-label="Φίλτρο κατάστασης">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>Όλες οι καταστάσεις</SelectItem>
            {STATE_OPTIONS.map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}
