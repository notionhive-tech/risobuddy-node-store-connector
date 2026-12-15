import type { Decimal, Money } from './contract.ts';

// Arithmetic on the contract's decimal strings without floating-point rounding errors:
// amounts become whole numbers of 1/10,000 (the contract allows four decimal places).
const SCALE = 10_000n;
const DECIMAL = /^(\d{1,12})(?:\.(\d{1,4}))?$/;

export function isDecimal(value: unknown): value is Decimal {
  return typeof value === 'string' && DECIMAL.test(value);
}

export function toUnits(amount: Decimal): bigint {
  const match = DECIMAL.exec(amount);
  if (!match) throw new Error(`Not a contract decimal: ${JSON.stringify(amount)}`);
  const [, whole = '0', fraction = ''] = match;
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(4, '0'));
}

// Two decimal places at least, more only when needed ("450.00", "0.125").
export function fromUnits(units: bigint): Decimal {
  if (units < 0n) throw new Error('Contract amounts cannot be negative');
  const whole = units / SCALE;
  const fraction = (units % SCALE)
    .toString()
    .padStart(4, '0')
    .replace(/0{1,2}$/, '');
  return `${whole}.${fraction.length < 2 ? fraction.padEnd(2, '0') : fraction}`;
}

export function compareDecimal(a: Decimal, b: Decimal): number {
  const diff = toUnits(a) - toUnits(b);
  return diff === 0n ? 0 : diff < 0n ? -1 : 1;
}

export function addMoney(currency: string, ...amounts: Money[]): Money {
  for (const money of amounts) {
    if (money.currency !== currency) throw new Error(`Cannot add ${money.currency} to ${currency}`);
  }
  return { amount: fromUnits(amounts.reduce((sum, m) => sum + toUnits(m.amount), 0n)), currency };
}

export function multiplyMoney(money: Money, quantity: number): Money {
  return { amount: fromUnits(toUnits(money.amount) * BigInt(quantity)), currency: money.currency };
}

export function sameMoney(a: Money, b: Money): boolean {
  return a.currency === b.currency && toUnits(a.amount) === toUnits(b.amount);
}
