import {
  categoryAndChildren,
  pageOf,
  plainText,
  productMatches,
  samePhone,
  summarizeVariants,
  type CatalogInfo,
  type Product,
  type StoreAdapter,
  type Variant,
} from '../src/index.ts';
import {
  categories,
  colors,
  deliveryAreas,
  orders,
  products,
  sizes,
  type ShopProduct,
} from './shop-data.ts';

// The adapter of the example shop: it turns the shop's own records into the contract's format.
// This is the part a store developer writes; everything else comes from the connector.

const CURRENCY = 'BDT';

export function shopAdapter(publicUrl: string): StoreAdapter {
  const toProduct = (record: ShopProduct): Product => {
    const variants: Variant[] = record.variants.map((v) => ({
      id: v.id,
      sku: v.sku,
      attributes: {
        ...(v.color && { color: v.color }),
        ...(v.size && { size: v.size }),
      },
      price: {
        amount: v.salePrice ?? v.price,
        ...(v.salePrice && { regular: v.price }),
        currency: CURRENCY,
      },
      inStock: v.stock > 0,
      stockQuantity: v.stock,
      minQuantity: 1,
      maxQuantity: 10,
    }));
    return {
      id: record.id,
      name: record.name,
      description: plainText(record.descriptionHtml),
      url: `${publicUrl}/product/${record.slug}`,
      images: [`${publicUrl}/images/${record.id}.svg`],
      category: record.category,
      ...(record.material && { attributes: { material: record.material } }),
      ...summarizeVariants(variants),
      variants,
    };
  };

  const published = () => products.filter((p) => p.published);

  return {
    async catalog(): Promise<CatalogInfo> {
      return {
        currency: CURRENCY,
        categories,
        attributes: [
          {
            code: 'color',
            label: 'Colour',
            values: Object.entries(colors).map(([code, label]) => ({ code, label })),
          },
          {
            code: 'size',
            label: 'Size',
            values: Object.entries(sizes).map(([code, label]) => ({ code, label })),
          },
        ],
        productUrlPatterns: ['/product/*'],
      };
    },

    async searchProducts(request) {
      const words = request.query.toLowerCase().split(/\s+/).filter(Boolean);
      const inCategory = request.filters?.category
        ? categoryAndChildren(categories, request.filters.category)
        : null;
      const found = published()
        .filter((p) => !inCategory || inCategory.has(p.category))
        .map(toProduct)
        .filter((p) => productMatches(p, request.filters))
        .map((p) => ({ product: p, score: score(p, words) }))
        .filter((r) => !words.length || r.score > 0)
        .sort((a, b) => b.score - a.score)
        .map((r) => r.product);
      const page = pageOf(found, request);
      return { products: page.items, nextPage: page.nextPage };
    },

    async getProduct(id) {
      const record = published().find((p) => p.id === id);
      return record ? toProduct(record) : null;
    },

    async similarProducts(id, limit) {
      const record = published().find((p) => p.id === id);
      if (!record) return null;
      const parent = categories.find((c) => c.code === record.category)?.parentCode;
      return published()
        .filter((p) => p.id !== id)
        .filter(
          (p) =>
            p.category === record.category ||
            (parent && categories.find((c) => c.code === p.category)?.parentCode === parent),
        )
        .slice(0, limit)
        .map(toProduct);
    },

    async deliveryOptions() {
      return deliveryAreas.map((area) => ({
        id: area.id,
        label: area.label,
        fee: { amount: area.fee, currency: CURRENCY },
        estimatedDays: { min: area.days[0], max: area.days[1] },
        ...(area.minimumOrder && {
          minimumOrder: { amount: area.minimumOrder, currency: CURRENCY },
        }),
      }));
    },

    // The connector has already re-quoted the order and found the total unchanged.
    async placeOrder(order) {
      const number = String(10_001 + orders.size);
      orders.set(number, {
        number,
        status: 'pending',
        phone: order.customer.phone,
        customerName: order.customer.name,
        address: [
          order.customer.address.line1,
          order.customer.address.area,
          order.customer.address.city,
        ]
          .filter(Boolean)
          .join(', '),
        lines: order.quote.lines.map((l) => ({
          variantId: l.variantId,
          quantity: l.quantity,
          unitPrice: l.unitPrice.amount,
        })),
        deliveryArea: order.deliveryOption.id,
        total: order.quote.total.amount,
        updatedAt: new Date(),
      });
      // A real store would also reduce stock here, in the same transaction as the order.
      return { orderNumber: number };
    },

    async orderStatus(orderNumber, phone) {
      const order = orders.get(orderNumber);
      if (!order || !samePhone(order.phone, phone)) return null;
      return { orderNumber, status: order.status, updatedAt: order.updatedAt.toISOString() };
    },
  };
}

function score(product: Product, words: string[]): number {
  const name = product.name.toLowerCase();
  const text = `${product.description} ${product.category ?? ''}`.toLowerCase();
  return words.reduce(
    (sum, word) => sum + (name.includes(word) ? 2 : text.includes(word) ? 1 : 0),
    0,
  );
}
