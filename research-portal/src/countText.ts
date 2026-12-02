/** Counts and values as people read them: "1 pot", "12 pots", and never "-0.0". */

/** The noun for a count: plural(1, "pot") is "pot", plural(2, "pot") is "pots". */
export function plural(count: number, singular: string, many = `${singular}s`) {
  return count === 1 ? singular : many;
}

/** "1 reading", "444 readings", "39,852 readings". */
export function countText(count: number, singular: string, many = `${singular}s`) {
  return `${count.toLocaleString("en-US")} ${plural(count, singular, many)}`;
}

/** toFixed, except that a value which rounds to zero is written without a minus sign. */
export function fixed(value: number, digits = 1) {
  const text = value.toFixed(digits);
  return Number(text) === 0 ? (0).toFixed(digits) : text;
}
