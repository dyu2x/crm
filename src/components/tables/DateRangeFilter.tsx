import { getPHDateInputValue } from '../../utils/formatters';
import React from 'react';

interface DateRangeFilterProps {
  startDate: string;
  endDate: string;
  onStartDateChange: (value: string) => void;
  onEndDateChange: (value: string) => void;
}

export const isWithinDateRange = (value: string | undefined, startDate: string, endDate: string): boolean => {
  if (!startDate && !endDate) return true;
  if (!value) return false;
  const raw = String(value);
  const calendarDay = /^\d{4}-\d{2}-\d{2}$/.test(raw)
    ? raw
    : (() => { const date = new Date(raw); return Number.isNaN(date.getTime()) ? '' : getPHDateInputValue(date); })();
  if (!calendarDay) return false;
  if (startDate && calendarDay < startDate) return false;
  if (endDate && calendarDay > endDate) return false;
  return true;
};

export const DateRangeFilter: React.FC<DateRangeFilterProps> = ({ startDate, endDate, onStartDateChange, onEndDateChange }) => (
  <div className="flex flex-wrap items-center gap-1.5">
    <label className="text-[11px] text-neutral-500 whitespace-nowrap">From
      <input aria-label="Filter from date" type="date" value={startDate} max={endDate || undefined} onChange={(e) => onStartDateChange(e.target.value)} className="ml-1 text-xs border border-neutral-300 rounded px-2 py-1.5 bg-white text-neutral-800" />
    </label>
    <label className="text-[11px] text-neutral-500 whitespace-nowrap">To
      <input aria-label="Filter to date" type="date" value={endDate} min={startDate || undefined} onChange={(e) => onEndDateChange(e.target.value)} className="ml-1 text-xs border border-neutral-300 rounded px-2 py-1.5 bg-white text-neutral-800" />
    </label>
  </div>
);
