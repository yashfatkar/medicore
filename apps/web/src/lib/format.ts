// All dates are shown on the hospital's clock, not the clock of the viewer's computer.
const cache = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string, options: Intl.DateTimeFormatOptions, locale = 'en-GB') {
  const key = JSON.stringify([timeZone, options, locale]);
  if (!cache.has(key)) cache.set(key, new Intl.DateTimeFormat(locale, { timeZone, ...options }));
  return cache.get(key)!;
}
export const clock = (iso: string, tz: string) => formatter(tz, { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
export const day = (iso: string, tz: string) => formatter(tz, { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso));
export const dayAndTime = (iso: string, tz: string) => `${formatter(tz, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso))} at ${clock(iso, tz)}`;
/** For plain dates such as "2027-01-04", which have no time zone. */
export const longDate = (date: string) => formatter('UTC', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${date}T00:00Z`));
export const shortDate = (date: string) => formatter('UTC', { weekday: 'short', day: 'numeric', month: 'short' }).format(new Date(`${date}T00:00Z`));
export const plainDate = (date: string) => formatter('UTC', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${date}T00:00Z`));

export const todayIn = (tz: string, now = new Date()) => formatter(tz, { year: 'numeric', month: '2-digit', day: '2-digit' }, 'en-CA').format(now);
export function addDays(date: string, days: number) {
  const d = new Date(`${date}T00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** "2027-01-04" + "09:00" on the hospital's clock, as an exact moment. */
export function toInstant(date: string, time: string, tz: string): string {
  const asUtc = Date.parse(`${date}T${time}:00Z`);
  const offsetAt = (ms: number) => {
    const p = Object.fromEntries(formatter(tz, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(ms).map((x) => [x.type, x.value]));
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`) - ms;
  };
  const first = asUtc - offsetAt(asUtc);
  return new Date(asUtc - offsetAt(first)).toISOString(); // second look is needed near a clock change
}

export function age(birth: string, today: string) {
  const years = Number(today.slice(0, 4)) - Number(birth.slice(0, 4));
  return today.slice(5) < birth.slice(5) ? years - 1 : years;
}

const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
export const money = (paise: number) => inr.format(paise / 100);
/** "1,250.50" to 125050. Works on the text, so there is no rounding error. Null if it is not an amount. */
export function toPaise(text: string): number | null {
  const m = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(text.trim().replace(/,/g, ''));
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null;
}
