// Formats of the RisoBuddy store contract (risobuddy-store.v1.openapi.yaml, served with the
// RisoBuddy backend). Kept identical to the backend's contract.types.ts: change both together.

// A non-negative decimal number as a string, such as "450.00". Never a JS number.
export type Decimal = string;
// ISO 4217 code, such as "BDT".
export type CurrencyCode = string;

export interface Money {
  amount: Decimal;
  currency: CurrencyCode;
}

// `amount` is what the customer pays; `regular` is the price before a sale, when on sale.
export interface Price {
  amount: Decimal;
  regular?: Decimal;
  currency: CurrencyCode;
}

// Attribute code to value code, such as { color: 'black', size: 'XL' }.
export type AttributeValues = Record<string, string>;

export const STORE_FEATURES = [
  'search',
  'similar',
  'delivery_options',
  'cod_orders',
  'order_status',
  'stock_quantity',
] as const;
export type StoreFeature = (typeof STORE_FEATURES)[number];

export interface StoreHealth {
  contractVersion: string;
  connector?: { name: string; version: string };
  platform?: { name: string; version?: string };
  features: StoreFeature[];
  // False when the merchant requires signed requests on the public routes too.
  publicProducts: boolean;
}

export interface Category {
  code: string;
  label: string;
  parentCode?: string;
}

export interface Attribute {
  code: string;
  label: string;
  values: Array<{ code: string; label: string }>;
}

export interface CatalogInfo {
  currency: CurrencyCode;
  categories: Category[];
  attributes: Attribute[];
  // Path patterns of product pages, `*` matching anything but `/`. Kept out of website imports.
  productUrlPatterns: string[];
}

export interface Variant {
  id: string;
  sku?: string;
  attributes: AttributeValues;
  price: Price;
  inStock: boolean;
  // Only with feature `stock_quantity`.
  stockQuantity?: number;
  // Limits of one order, not the stock level.
  minQuantity: number;
  maxQuantity: number;
}

export interface Product {
  id: string;
  name: string;
  // Plain text, no HTML.
  description: string;
  url: string;
  images: string[];
  // Code of the main category, or null.
  category: string | null;
  // Attributes shared by every variant, such as material.
  attributes?: AttributeValues;
  // The lowest variant price.
  price: Price;
  // True when at least one variant is in stock.
  inStock: boolean;
  // At least one. A product without options has one variant with no attributes.
  variants: Variant[];
}

export interface SearchFilters {
  // Includes subcategories.
  category?: string;
  attributes?: AttributeValues;
  // Inclusive limits on a variant's amount. Never converted between currencies.
  price?: { min?: Decimal; max?: Decimal; currency: CurrencyCode };
  inStockOnly?: boolean;
}

export interface SearchRequest {
  query: string;
  filters?: SearchFilters;
  // The `nextPage` of the previous answer.
  page?: string;
  limit?: number;
}

export interface ProductList {
  products: Product[];
  nextPage: string | null;
}

export interface SimilarProducts {
  products: Product[];
}

export interface OrderItem {
  productId: string;
  variantId: string;
  quantity: number;
}

export interface DeliveryOption {
  id: string;
  label: string;
  fee: Money;
  estimatedDays?: { min: number; max: number };
  minimumOrder?: Money;
}

export interface DeliveryOptions {
  options: DeliveryOption[];
}

export interface QuoteRequest {
  items: OrderItem[];
  deliveryOptionId: string;
}

export interface QuoteLine {
  productId: string;
  variantId: string;
  name: string;
  quantity: number;
  unitPrice: Money;
  lineTotal: Money;
}

export interface Quote {
  lines: QuoteLine[];
  subtotal: Money;
  deliveryFee: Money;
  total: Money;
}

export interface Customer {
  name: string;
  // E.164, such as "+8801712345678".
  phone: string;
  address: { line1: string; line2?: string; area?: string; city: string; postcode?: string };
  note?: string;
}

export interface OrderRequest {
  items: OrderItem[];
  deliveryOptionId: string;
  customer: Customer;
  // The total of the quote the customer confirmed.
  expectedTotal: Money;
  paymentMethod: 'cod';
}

export const ORDER_STATES = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'] as const;
export type OrderState = (typeof ORDER_STATES)[number];

export interface Order {
  orderNumber: string;
  status: OrderState;
  total: Money;
}

export interface OrderStatusRequest {
  orderNumber: string;
  phone: string;
}

export interface OrderStatus {
  orderNumber: string;
  status: OrderState;
  updatedAt: string;
}

export const CONTRACT_ERROR_CODES = [
  'bad_request',
  'unauthorized',
  'not_found',
  'unsupported_feature',
  'rate_limited',
  'quote_changed',
  'out_of_stock',
  'below_minimum_order',
  'delivery_unavailable',
  'idempotency_conflict',
  'internal_error',
] as const;
export type ContractErrorCode = (typeof CONTRACT_ERROR_CODES)[number];

export interface ContractError {
  error: {
    code: ContractErrorCode;
    // For logs, never shown to customers.
    message: string;
    // With `quote_changed`: the new quote to confirm.
    quote?: Quote;
    // With `out_of_stock`: the items that are not available.
    items?: OrderItem[];
  };
}

// Version of the contract this connector implements, reported in `health`.
export const CONTRACT_VERSION = '1.0.0';
