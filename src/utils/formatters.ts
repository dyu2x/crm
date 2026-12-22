export const PH_TIME_ZONE = 'Asia/Manila';
export const PH_LOCALE = 'en-PH';
export const APP_CURRENCY = 'PHP';

function parseDate(value: Date | string | number): Date {
  if (value instanceof Date) return value;
  const raw = String(value ?? '').trim();
  // A SQL/ISO date-only value represents a calendar day, not UTC midnight.
  // Noon UTC avoids moving it to the previous/next day during Manila formatting.
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return new Date(`${raw}T12:00:00.000Z`);
  return new Date(value);
}

export function formatPHDate(value: Date | string | number, fallback = '—'): string {
  const date = parseDate(value);
  if (Number.isNaN(date.getTime())) return fallback;
  return new Intl.DateTimeFormat(PH_LOCALE, { timeZone: PH_TIME_ZONE, day: '2-digit', month: 'short', year: 'numeric' }).format(date);
}

export function formatPHDateTime(value: Date | string | number, fallback = '—'): string {
  const date = parseDate(value);
  if (Number.isNaN(date.getTime())) return fallback;
  return new Intl.DateTimeFormat(PH_LOCALE, { timeZone: PH_TIME_ZONE, dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

export function formatPHTime(value: Date | string | number, fallback = '—'): string {
  const date = parseDate(value);
  if (Number.isNaN(date.getTime())) return fallback;
  return new Intl.DateTimeFormat(PH_LOCALE, { timeZone: PH_TIME_ZONE, hour: '2-digit', minute: '2-digit' }).format(date);
}

export function formatPHP(value: number | string | null | undefined): string {
  const amount = Number(value ?? 0);
  return new Intl.NumberFormat(PH_LOCALE, { style: 'currency', currency: APP_CURRENCY, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number.isFinite(amount) ? amount : 0);
}

export function getPHDateInputValue(value: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: PH_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(value);
  const part = (type: string) => parts.find(item => item.type === type)?.value || '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function formatPHMonthShort(value: Date): string {
  return new Intl.DateTimeFormat(PH_LOCALE, { timeZone: PH_TIME_ZONE, month: 'short' }).format(value);
}
