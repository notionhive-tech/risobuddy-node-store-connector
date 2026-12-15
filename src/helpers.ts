import type {
  Category,
  Price,
  Product,
  SearchFilters,
  SearchRequest,
  Variant,
} from './contract.ts';
import { compareDecimal } from './decimal.ts';

// Helpers for adapters. None of them is required.

// The contract's search rule: attribute, price and stock filters must all match the SAME
// variant. A black L and a red XL are not a black XL. Category is not checked here.
export function variantMatches(variant: Variant, filters: SearchFilters = {}): boolean {
  for (const [code, value] of Object.entries(filters.attributes ?? {})) {
    if (variant.attributes[code]?.toLowerCase() !== value.toLowerCase()) return false;
  }
  if (filters.price) {
    if (variant.price.currency !== filters.price.currency) return false;
    if (filters.price.min && compareDecimal(variant.price.amount, filters.price.min) < 0)
      return false;
    if (filters.price.max && compareDecimal(variant.price.amount, filters.price.max) > 0)
      return false;
  }
  if (filters.inStockOnly && !variant.inStock) return false;
  return true;
}

export function productMatches(product: Product, filters: SearchFilters = {}): boolean {
  return product.variants.some((variant) => variantMatches(variant, filters));
}

// The category and all its subcategories, for the category filter.
export function categoryAndChildren(categories: Category[], code: string): Set<string> {
  const found = new Set([code]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const category of categories) {
      if (category.parentCode && found.has(category.parentCode) && !found.has(category.code)) {
        found.add(category.code);
        grew = true;
      }
    }
  }
  return found;
}

// A page of an already sorted list, with an offset as the `nextPage` cursor.
export function pageOf<T>(
  items: T[],
  request: Pick<SearchRequest, 'page' | 'limit'>,
): { items: T[]; nextPage: string | null } {
  const limit = request.limit ?? 10;
  const offset = Math.max(0, Number.parseInt(request.page ?? '0', 10) || 0);
  const next = offset + limit;
  return {
    items: items.slice(offset, next),
    nextPage: next < items.length ? String(next) : null,
  };
}

// A product's card price and stock from its variants: the lowest price and "any in stock".
export function summarizeVariants(variants: Variant[]): { price: Price; inStock: boolean } {
  const first = variants[0];
  if (!first) throw new Error('A product needs at least one variant');
  const lowest = variants.reduce((low, v) =>
    compareDecimal(v.price.amount, low.price.amount) < 0 ? v : low,
  );
  return { price: { ...lowest.price }, inStock: variants.some((v) => v.inStock) };
}

// True when two phone numbers have the same digits, ignoring spaces, dashes and a missing
// country code ("+880 1712-345678" and "01712345678"). For order status checks.
export function samePhone(a: string, b: string): boolean {
  const digits = (phone: string) => phone.replace(/\D/g, '');
  const x = digits(a);
  const y = digits(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  // A local number written without the country code, possibly with a leading 0.
  const local = short.replace(/^0/, '');
  return local.length >= 6 && long.endsWith(local);
}

// HTML to plain text for product descriptions (the contract wants no HTML).
export function plainText(html: string, max = 5000): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/p>|<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim()
    .slice(0, max);
}
