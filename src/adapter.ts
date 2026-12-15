import type {
  CatalogInfo,
  Customer,
  DeliveryOption,
  OrderItem,
  OrderState,
  OrderStatus,
  Product,
  ProductList,
  Quote,
  QuoteRequest,
  SearchRequest,
} from './contract.ts';

// What a store gives the connector: functions that read its own database. The connector
// does everything else: routes, signatures, request checks, rate limits, quotes, order
// idempotency and the contract's answer formats.
//
// Optional functions turn on optional features: `similarProducts` → `similar`,
// `deliveryOptions` → `delivery_options`, `deliveryOptions` with `placeOrder` → `cod_orders`,
// `orderStatus` → `order_status`.
//
// Throw `ContractError` for an answer the contract defines (such as `out_of_stock`). Any
// other error becomes `500 internal_error`; its message is logged, never sent.
export interface StoreAdapter {
  // Currency, categories, filterable attributes and product page patterns. Cached by the
  // connector for `catalogCacheSeconds`.
  catalog(): Promise<CatalogInfo>;

  // Published products matching the request, best match first, at most `request.limit`
  // (already defaulted to 10). Attribute, price and stock filters must match the SAME
  // variant: `productMatches()` does that for products already loaded. The category filter
  // includes subcategories: `categoryAndChildren()` lists them. The connector drops any
  // product that breaks the same-variant rule, as a safety net.
  searchProducts(request: SearchRequest & { limit: number }): Promise<ProductList>;

  // A published product, or null.
  getProduct(id: string): Promise<Product | null>;

  // Related products without the product itself, or null when the product does not exist.
  similarProducts?(id: string, limit: number): Promise<Product[] | null>;

  // Delivery areas for these items. Unknown products are `not_found`.
  deliveryOptions?(items: OrderItem[]): Promise<DeliveryOption[]>;

  // Prices an order. Optional: by default the connector builds the quote from `getProduct`
  // and `deliveryOptions`, checking stock, order quantity limits and minimum orders.
  quote?(request: QuoteRequest): Promise<Quote>;

  // Creates a PENDING cash-on-delivery order. Called only after the connector has quoted the
  // order again and found the customer's total unchanged, and only once per Idempotency-Key.
  placeOrder?(order: PlaceOrderInput): Promise<{ orderNumber: string; status?: OrderState }>;

  // The order's status, or null when the order does not exist OR the phone does not match it.
  // `samePhone()` compares phone numbers written differently.
  orderStatus?(orderNumber: string, phone: string): Promise<OrderStatus | null>;
}

export interface PlaceOrderInput {
  items: OrderItem[];
  deliveryOption: DeliveryOption;
  customer: Customer;
  // The quote the customer confirmed, just recalculated by the connector.
  quote: Quote;
  paymentMethod: 'cod';
  // Store it with the order if the store wants its own duplicate check.
  idempotencyKey: string;
}
