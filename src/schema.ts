// The contract's formats as small schemas, mirroring risobuddy-store.v1.openapi.yaml. The
// connector checks RisoBuddy's requests and the adapter's answers with them, and the contract
// test suite checks a store's answers. Objects accept no unknown fields, as in the contract.

export type Schema =
  | { type: 'string'; min?: number; max?: number; pattern?: RegExp; values?: readonly string[] }
  | { type: 'integer'; min?: number; max?: number }
  | { type: 'boolean' }
  | { type: 'nullable'; schema: Schema }
  | { type: 'array'; items: Schema; min?: number; max?: number; unique?: boolean }
  | { type: 'object'; props: Record<string, Schema>; required: readonly string[] }
  | { type: 'map'; values: Schema; max?: number };

// Problems found, each naming the field: `products[0].variants[1].price.amount is not ...`.
export function check(value: unknown, schema: Schema, path = 'body'): string[] {
  const problems: string[] = [];
  walk(value, schema, path, problems);
  return problems;
}

function walk(value: unknown, schema: Schema, path: string, problems: string[]): void {
  switch (schema.type) {
    case 'string': {
      if (typeof value !== 'string') return void problems.push(`${path} must be a string`);
      if (schema.min !== undefined && value.length < schema.min)
        problems.push(`${path} must have at least ${schema.min} characters`);
      if (schema.max !== undefined && value.length > schema.max)
        problems.push(`${path} must have at most ${schema.max} characters`);
      if (schema.pattern && !schema.pattern.test(value))
        problems.push(`${path} has the wrong format (${JSON.stringify(value.slice(0, 40))})`);
      if (schema.values && !schema.values.includes(value))
        problems.push(`${path} must be one of ${schema.values.join(', ')}`);
      return;
    }
    case 'integer': {
      if (!Number.isInteger(value)) return void problems.push(`${path} must be a whole number`);
      const n = value as number;
      if (schema.min !== undefined && n < schema.min)
        problems.push(`${path} must be at least ${schema.min}`);
      if (schema.max !== undefined && n > schema.max)
        problems.push(`${path} must be at most ${schema.max}`);
      return;
    }
    case 'boolean':
      if (typeof value !== 'boolean') problems.push(`${path} must be true or false`);
      return;
    case 'nullable':
      if (value !== null) walk(value, schema.schema, path, problems);
      return;
    case 'array': {
      if (!Array.isArray(value)) return void problems.push(`${path} must be a list`);
      if (schema.min !== undefined && value.length < schema.min)
        problems.push(`${path} must have at least ${schema.min} items`);
      if (schema.max !== undefined && value.length > schema.max)
        problems.push(`${path} must have at most ${schema.max} items`);
      if (schema.unique && new Set(value.map((v) => JSON.stringify(v))).size !== value.length)
        problems.push(`${path} has repeated items`);
      value.forEach((item, i) => walk(item, schema.items, `${path}[${i}]`, problems));
      return;
    }
    case 'object': {
      if (!isPlainObject(value)) return void problems.push(`${path} must be an object`);
      for (const key of schema.required) {
        if (value[key] === undefined) problems.push(`${path}.${key} is missing`);
      }
      for (const [key, item] of Object.entries(value)) {
        const prop = schema.props[key];
        if (!prop) problems.push(`${path}.${key} is not part of the contract`);
        else if (item !== undefined) walk(item, prop, `${path}.${key}`, problems);
      }
      return;
    }
    case 'map': {
      if (!isPlainObject(value)) return void problems.push(`${path} must be an object`);
      const entries = Object.entries(value);
      if (schema.max !== undefined && entries.length > schema.max)
        problems.push(`${path} must have at most ${schema.max} entries`);
      for (const [key, item] of entries) walk(item, schema.values, `${path}.${key}`, problems);
      return;
    }
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// The contract's components.

const str = (max?: number, min?: number): Schema => ({ type: 'string', max, min });
const int = (min?: number, max?: number): Schema => ({ type: 'integer', min, max });
const bool: Schema = { type: 'boolean' };
const obj = (props: Record<string, Schema>, required: readonly string[]): Schema => ({
  type: 'object',
  props,
  required,
});
const list = (items: Schema, min?: number, max?: number): Schema => ({
  type: 'array',
  items,
  min,
  max,
});

const decimal: Schema = { type: 'string', pattern: /^\d{1,12}(\.\d{1,4})?$/ };
const currency: Schema = { type: 'string', pattern: /^[A-Z]{3}$/ };
const code = str(100, 1);
const id = str(128, 1);
const httpUrl: Schema = { type: 'string', max: 2000, pattern: /^https?:\/\/[^\s]+$/i };
const phone: Schema = { type: 'string', pattern: /^\+[1-9]\d{6,14}$/ };
const money = obj({ amount: decimal, currency }, ['amount', 'currency']);
const price = obj({ amount: decimal, regular: decimal, currency }, ['amount', 'currency']);
const attributeValues: Schema = { type: 'map', values: code, max: 20 };
const orderState: Schema = {
  type: 'string',
  values: ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled'],
};

export const FEATURE_NAMES = [
  'search',
  'similar',
  'delivery_options',
  'cod_orders',
  'order_status',
  'stock_quantity',
] as const;

export const ERROR_CODES = [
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

const variant = obj(
  {
    id,
    sku: str(),
    attributes: attributeValues,
    price,
    inStock: bool,
    stockQuantity: int(0),
    minQuantity: int(1),
    maxQuantity: int(1),
  },
  ['id', 'attributes', 'price', 'inStock', 'minQuantity', 'maxQuantity'],
);

const product = obj(
  {
    id,
    name: str(300),
    description: str(5000),
    url: httpUrl,
    images: list(httpUrl, 0, 10),
    category: { type: 'nullable', schema: code },
    attributes: attributeValues,
    price,
    inStock: bool,
    variants: list(variant, 1, 200),
  },
  ['id', 'name', 'description', 'url', 'images', 'category', 'price', 'inStock', 'variants'],
);

const orderItem = obj({ productId: id, variantId: id, quantity: int(1, 1000) }, [
  'productId',
  'variantId',
  'quantity',
]);
const orderItems = list(orderItem, 1, 20);

const quote = obj(
  {
    lines: list(
      obj(
        {
          productId: str(),
          variantId: str(),
          name: str(),
          quantity: int(1),
          unitPrice: money,
          lineTotal: money,
        },
        ['productId', 'variantId', 'name', 'quantity', 'unitPrice', 'lineTotal'],
      ),
    ),
    subtotal: money,
    deliveryFee: money,
    total: money,
  },
  ['lines', 'subtotal', 'deliveryFee', 'total'],
);

export const schemas = {
  health: obj(
    {
      contractVersion: { type: 'string', pattern: /^1\.\d+\.\d+$/ },
      connector: obj({ name: str(), version: str() }, ['name', 'version']),
      platform: obj({ name: str(), version: str() }, ['name']),
      features: { type: 'array', items: { type: 'string', values: FEATURE_NAMES }, unique: true },
      publicProducts: bool,
    },
    ['contractVersion', 'features', 'publicProducts'],
  ),
  catalog: obj(
    {
      currency,
      categories: list(obj({ code, label: str(), parentCode: code }, ['code', 'label'])),
      attributes: list(
        obj({ code, label: str(), values: list(obj({ code, label: str() }, ['code', 'label'])) }, [
          'code',
          'label',
          'values',
        ]),
      ),
      productUrlPatterns: list(str()),
    },
    ['currency', 'categories', 'attributes', 'productUrlPatterns'],
  ),
  product,
  productList: obj({ products: list(product), nextPage: { type: 'nullable', schema: str() } }, [
    'products',
    'nextPage',
  ]),
  similarProducts: obj({ products: list(product) }, ['products']),
  deliveryOptions: obj(
    {
      options: list(
        obj(
          {
            id,
            label: str(),
            fee: money,
            estimatedDays: obj({ min: int(0), max: int(0) }, ['min', 'max']),
            minimumOrder: money,
          },
          ['id', 'label', 'fee'],
        ),
      ),
    },
    ['options'],
  ),
  quote,
  order: obj({ orderNumber: str(64, 1), status: orderState, total: money }, [
    'orderNumber',
    'status',
    'total',
  ]),
  orderStatus: obj(
    {
      orderNumber: str(),
      status: orderState,
      updatedAt: {
        type: 'string',
        pattern: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/,
      },
    },
    ['orderNumber', 'status', 'updatedAt'],
  ),
  error: obj(
    {
      error: obj(
        {
          code: { type: 'string', values: ERROR_CODES },
          message: str(),
          quote,
          items: list(orderItem),
        },
        ['code', 'message'],
      ),
    },
    ['error'],
  ),

  // Requests RisoBuddy sends.
  searchRequest: obj(
    {
      query: str(200),
      filters: obj(
        {
          category: code,
          attributes: attributeValues,
          price: obj({ min: decimal, max: decimal, currency }, ['currency']),
          inStockOnly: bool,
        },
        [],
      ),
      page: str(500),
      limit: int(1, 20),
    },
    ['query'],
  ),
  deliveryOptionsRequest: obj({ items: orderItems }, ['items']),
  quoteRequest: obj({ items: orderItems, deliveryOptionId: id }, ['items', 'deliveryOptionId']),
  orderRequest: obj(
    {
      items: orderItems,
      deliveryOptionId: id,
      customer: obj(
        {
          name: str(100, 1),
          phone,
          address: obj(
            {
              line1: str(200, 1),
              line2: str(200),
              area: str(100),
              city: str(100, 1),
              postcode: str(20),
            },
            ['line1', 'city'],
          ),
          note: str(500),
        },
        ['name', 'phone', 'address'],
      ),
      expectedTotal: money,
      paymentMethod: { type: 'string', values: ['cod'] },
    },
    ['items', 'deliveryOptionId', 'customer', 'expectedTotal', 'paymentMethod'],
  ),
  orderStatusRequest: obj({ orderNumber: str(64, 1), phone }, ['orderNumber', 'phone']),
} satisfies Record<string, Schema>;
