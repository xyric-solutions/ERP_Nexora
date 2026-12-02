/**
 * Deterministic random generation. The same seed always produces the same plan,
 * so expected.json can be recomputed without reading anything back from Nexora.
 */
export class Random {
  #state: number;

  constructor(seed: number) {
    this.#state = seed >>> 0 || 0x9e3779b9;
  }

  /** mulberry32: small, fast and good enough for synthetic business data. */
  next() {
    let t = (this.#state = (this.#state + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Independent stream for one module, so adding data elsewhere never reshuffles it. */
  fork(label: string) {
    let hash = this.#state;
    for (const char of label) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
    return new Random(hash);
  }

  int(min: number, max: number) {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  chance(probability: number) {
    return this.next() < probability;
  }

  pick<T>(items: readonly T[]): T {
    if (!items.length) throw new Error("Cannot pick from an empty list");
    return items[Math.floor(this.next() * items.length)]!;
  }

  weighted<T>(choices: readonly (readonly [T, number])[]): T {
    const total = choices.reduce((sum, [, weight]) => sum + weight, 0);
    let roll = this.next() * total;
    for (const [value, weight] of choices) if ((roll -= weight) < 0) return value;
    return choices[choices.length - 1]![0];
  }

  sample<T>(items: readonly T[], count: number): T[] {
    const copy = [...items];
    for (let index = copy.length - 1; index > 0; index--) {
      const swap = Math.floor(this.next() * (index + 1));
      [copy[index], copy[swap]] = [copy[swap]!, copy[index]!];
    }
    return copy.slice(0, count);
  }

  /** Whole currency units scaled to cents, returned as an exact decimal string. */
  amount(min: number, max: number, step = 1) {
    const steps = Math.floor((max - min) / step);
    return toMoney(Math.round((min + this.int(0, steps) * step) * 100));
  }

  /** ISO date between two ISO dates, inclusive. */
  date(from: string, to: string) {
    const start = Date.parse(from + "T00:00:00Z");
    const end = Date.parse(to + "T00:00:00Z");
    const days = Math.round((end - start) / 86_400_000);
    return addDays(from, this.int(0, days));
  }
}

export function addDays(date: string, days: number) {
  const value = new Date(Date.parse(date + "T00:00:00Z") + days * 86_400_000);
  return value.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(to + "T00:00:00Z") - Date.parse(from + "T00:00:00Z")) / 86_400_000);
}

/** Money is carried as integer cents in the plan to keep expected totals exact. */
export function toMoney(cents: number) {
  const sign = cents < 0 ? "-" : "";
  const absolute = Math.abs(cents);
  return `${sign}${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, "0")}`;
}

export function toCents(amount: string) {
  const [whole, fraction = ""] = amount.trim().replace(/^-/, "").split(".");
  const cents = Number(whole) * 100 + Number((fraction + "00").slice(0, 2));
  return amount.trim().startsWith("-") ? -cents : cents;
}

export const firstNames = [
  "Ayesha", "Bilal", "Fatima", "Hamza", "Hira", "Imran", "Kashif", "Mahnoor", "Nadia", "Omar",
  "Rabia", "Saad", "Sana", "Tariq", "Usman", "Zainab", "Ali", "Amna", "Asad", "Farah",
  "Haris", "Iqra", "Junaid", "Kiran", "Maryam", "Noman", "Saba", "Shoaib", "Umair", "Wajiha",
  "Emma", "Liam", "Olivia", "Noah", "Sofia", "Lucas", "Mia", "Ethan", "Chloe", "Daniel",
] as const;

export const lastNames = [
  "Ahmed", "Akhtar", "Baig", "Butt", "Chaudhry", "Farooq", "Hussain", "Iqbal", "Javed", "Khan",
  "Malik", "Mirza", "Qureshi", "Rana", "Raza", "Saeed", "Shah", "Siddiqui", "Sheikh", "Zaidi",
  "Anderson", "Brown", "Clarke", "Davies", "Evans", "Fischer", "Garcia", "Hughes", "Rossi", "Walker",
] as const;

const companyStems = [
  "Indus", "Ravi", "Margalla", "Karakoram", "Saffron", "Crescent", "Lahore", "Gulberg", "Clifton", "Hunza",
  "Northgate", "Bluewater", "Silverline", "Oakridge", "Harbour", "Summit", "Cedar", "Meridian", "Falcon", "Granite",
] as const;
const companyTrades = [
  "Traders", "Textiles", "Builders", "Electricals", "Logistics", "Retail", "Engineering", "Supplies",
  "Hospitality", "Pharma", "Foods", "Interiors", "Motors", "Solar", "Furnishings", "Packaging",
] as const;
const companySuffixes = ["(Pvt) Ltd", "Ltd", "& Co", "Enterprises", "International", "Trading LLC", "Group"] as const;

export const cities = [
  "Lahore", "Karachi", "Islamabad", "Rawalpindi", "Faisalabad", "Multan", "Peshawar", "Sialkot", "Quetta", "Hyderabad",
] as const;
export const foreignCities = ["Dubai", "London", "Toronto", "Singapore", "New York", "Frankfurt"] as const;

/** Unique, human-looking company names; the index suffix guarantees uniqueness at any volume. */
export function companyName(random: Random, index: number) {
  const name = `${random.pick(companyStems)} ${random.pick(companyTrades)} ${random.pick(companySuffixes)}`;
  return index < companyStems.length * companyTrades.length ? name : `${name} ${index}`;
}

export function personName(random: Random) {
  return { first: random.pick(firstNames), last: random.pick(lastNames) };
}

/** Lower-case, address-safe slug for synthetic `.example.invalid` contact data. */
export function slug(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
}
