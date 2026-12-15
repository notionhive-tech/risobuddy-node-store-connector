import type { ContractErrorCode, OrderItem, Quote } from './contract.ts';

// An error the contract defines. Adapters throw it to give RisoBuddy a specific answer, for
// example `new ContractError('out_of_stock', 'Sold out', { items })`. Any other error thrown
// by an adapter becomes `500 internal_error`, and its message stays in the store's own logs.
export class ContractError extends Error {
  readonly code: ContractErrorCode;
  readonly quote: Quote | undefined;
  readonly items: OrderItem[] | undefined;

  constructor(
    code: ContractErrorCode,
    message: string,
    extra: { quote?: Quote; items?: OrderItem[] } = {},
  ) {
    super(message);
    this.name = 'ContractError';
    this.code = code;
    this.quote = extra.quote;
    this.items = extra.items;
  }

  get status(): number {
    return STATUS[this.code];
  }

  toBody(): { error: Record<string, unknown> } {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.quote && { quote: this.quote }),
        ...(this.items && { items: this.items }),
      },
    };
  }
}

const STATUS: Record<ContractErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  not_found: 404,
  unsupported_feature: 404,
  rate_limited: 429,
  quote_changed: 409,
  out_of_stock: 409,
  below_minimum_order: 409,
  delivery_unavailable: 409,
  idempotency_conflict: 409,
  internal_error: 500,
};
