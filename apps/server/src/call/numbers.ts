/**
 * The only numbers the operator texts: Indian mobiles. A number without a plus, with a leading 0 or 91, or with
 * spaces and dashes is brought to +91 and ten digits (the first 6 to 9). Anything else, "anonymous" included, is null.
 */
export function indianMobile(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!/^[+\d\s-]+$/.test(s)) return null;
  const c = s.replace(/[\s-]/g, '');
  let d: string;
  if (c.startsWith('+')) {
    if (!c.startsWith('+91')) return null;
    d = c.slice(3);
  } else if (/^91\d{10}$/.test(c)) d = c.slice(2);
  else if (/^0\d{10}$/.test(c)) d = c.slice(1);
  else d = c;
  return /^[6-9]\d{9}$/.test(d) ? `+91${d}` : null;
}
