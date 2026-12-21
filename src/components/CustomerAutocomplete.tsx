import React, { useEffect, useMemo, useState } from 'react';
import type { Customer } from '../types';
import { customerDisplayLabel, searchCustomerIndex, type CustomerSearchIndex } from '../utils/customerSearch';

type Props = {
  customerIndex: CustomerSearchIndex;
  value: string;
  onChange: (customerId: string) => void;
};

export const CustomerAutocomplete: React.FC<Props> = ({ customerIndex, value, onChange }) => {
  const selectedCustomer = value ? customerIndex.byId.get(value) : undefined;
  const selectedLabel = customerDisplayLabel(selectedCustomer);
  const [query, setQuery] = useState(selectedCustomer ? selectedLabel : '');
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  useEffect(() => {
    setQuery(selectedCustomer ? selectedLabel : '');
  }, [selectedCustomer, selectedLabel]);

  const filteredCustomers = useMemo(() => searchCustomerIndex(customerIndex, query).slice(0, 30), [customerIndex, query]);
  const options = useMemo(() => [undefined, ...filteredCustomers], [filteredCustomers]);

  const selectCustomer = (customer?: Customer) => {
    onChange(customer?.id || '');
    setQuery(customer ? customerDisplayLabel(customer) : '');
    setOpen(false);
    setHighlightedIndex(0);
  };

  return (
    <div
      className="relative"
      onBlur={event => {
        const nextTarget = event.relatedTarget as Node | null;
        if (!nextTarget || !event.currentTarget.contains(nextTarget)) {
          setOpen(false);
          setQuery(selectedCustomer ? selectedLabel : '');
        }
      }}
    >
      <input
        type="text"
        value={query}
        onChange={event => {
          setQuery(event.currentTarget.value);
          setOpen(true);
          setHighlightedIndex(0);
        }}
        onFocus={event => {
          event.currentTarget.select();
          setOpen(true);
          setHighlightedIndex(0);
        }}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault();
            setOpen(false);
            setQuery(selectedCustomer ? selectedLabel : '');
          } else if (event.key === 'ArrowDown' && options.length) {
            event.preventDefault();
            setOpen(true);
            setHighlightedIndex(index => Math.min(index + 1, options.length - 1));
          } else if (event.key === 'ArrowUp' && options.length) {
            event.preventDefault();
            setHighlightedIndex(index => Math.max(index - 1, 0));
          } else if (event.key === 'Enter') {
            event.preventDefault();
            selectCustomer(options[highlightedIndex]);
          }
        }}
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        aria-label="Cari customer atau member"
        placeholder="Cari nama, nomor member, atau telepon..."
        className="w-full px-3 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-xs focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
      />
      {open && (
        <div role="listbox" className="absolute z-30 mt-1 max-h-52 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white p-1 shadow-xl">
          {options.map((customer, index) => (
            <button
              key={customer?.id || 'customer-empty'}
              type="button"
              onPointerDown={event => {
                event.preventDefault();
                selectCustomer(customer);
              }}
              aria-selected={index === highlightedIndex}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs ${index === highlightedIndex ? 'bg-emerald-50' : 'hover:bg-slate-50'}`}
            >
              <span className="min-w-0">
                <span className="block truncate font-bold text-slate-700">{customer ? customer.name : 'Customer Umum (Non-Member)'}</span>
                {customer && <span className="block truncate text-[10px] text-slate-400">{customer.memberNo} · {customer.phone || '-'}</span>}
              </span>
            </button>
          ))}
          {options.length === 1 && <span className="block px-2.5 py-2 text-xs text-slate-400">Customer tidak ditemukan.</span>}
        </div>
      )}
    </div>
  );
};
