import type { StoreAdapter } from './adapter.ts';
import type {
  CatalogInfo,
  DeliveryOption,
  OrderItem,
  Product,
  Quote,
  QuoteLine,
} from './contract.ts';
import { addMoney, compareDecimal, multiplyMoney } from './decimal.ts';
import { ContractError } from './errors.ts';

// The connector's own quote, built from the adapter's products and delivery options, with the
// store's current prices and stock. Creates and reserves nothing.
export async function buildQuote(options: {
  adapter: StoreAdapter;
  catalog: CatalogInfo;
  items: OrderItem[];
  deliveryOptionId: string;
}): Promise<{ quote: Quote; deliveryOption: DeliveryOption }> {
  const { adapter, catalog, items } = options;
  const products = new Map<string, Product>();
  const unavailable: OrderItem[] = [];
  const lines: QuoteLine[] = [];

  for (const item of items) {
    let product = products.get(item.productId);
    if (!product) {
      product = (await adapter.getProduct(item.productId)) ?? undefined;
      if (!product) throw new ContractError('not_found', `No product ${item.productId}`);
      products.set(item.productId, product);
    }
    const variant = product.variants.find((v) => v.id === item.variantId);
    if (!variant) {
      throw new ContractError(
        'not_found',
        `Product ${item.productId} has no variant ${item.variantId}`,
      );
    }
    if (item.quantity < variant.minQuantity || item.quantity > variant.maxQuantity) {
      throw new ContractError(
        'bad_request',
        `Quantity of ${item.variantId} must be between ${variant.minQuantity} and ${variant.maxQuantity}`,
      );
    }
    const stockShort = variant.stockQuantity !== undefined && item.quantity > variant.stockQuantity;
    if (!variant.inStock || stockShort) {
      unavailable.push(item);
      continue;
    }
    if (variant.price.currency !== catalog.currency) {
      throw new Error(
        `Variant ${variant.id} is priced in ${variant.price.currency}, the catalogue in ${catalog.currency}`,
      );
    }
    const unitPrice = { amount: variant.price.amount, currency: variant.price.currency };
    lines.push({
      productId: product.id,
      variantId: variant.id,
      name: lineName(product.name, variant.attributes, catalog),
      quantity: item.quantity,
      unitPrice,
      lineTotal: multiplyMoney(unitPrice, item.quantity),
    });
  }
  if (unavailable.length) {
    throw new ContractError('out_of_stock', 'Some items are not available', { items: unavailable });
  }

  if (!adapter.deliveryOptions) throw new ContractError('unsupported_feature', 'No delivery');
  const deliveryOption = (await adapter.deliveryOptions(items)).find(
    (o) => o.id === options.deliveryOptionId,
  );
  if (!deliveryOption) {
    throw new ContractError(
      'delivery_unavailable',
      `Delivery option ${options.deliveryOptionId} is not available for these items`,
    );
  }

  const subtotal = addMoney(catalog.currency, ...lines.map((l) => l.lineTotal));
  if (
    deliveryOption.minimumOrder &&
    compareDecimal(subtotal.amount, deliveryOption.minimumOrder.amount) < 0
  ) {
    throw new ContractError(
      'below_minimum_order',
      `The minimum order for ${deliveryOption.label} is ${deliveryOption.minimumOrder.amount}`,
    );
  }
  const deliveryFee = { ...deliveryOption.fee };
  return {
    quote: {
      lines,
      subtotal,
      deliveryFee,
      total: addMoney(catalog.currency, subtotal, deliveryFee),
    },
    deliveryOption,
  };
}

// "Classic Cotton T-Shirt (Black, XL)", using the catalogue's labels.
function lineName(name: string, attributes: Record<string, string>, catalog: CatalogInfo): string {
  const labels = Object.entries(attributes).map(([code, value]) => {
    const attribute = catalog.attributes.find((a) => a.code === code);
    return attribute?.values.find((v) => v.code === value)?.label ?? value;
  });
  return labels.length ? `${name} (${labels.join(', ')})` : name;
}
