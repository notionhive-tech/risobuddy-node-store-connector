// The example shop's "database": a small clothing and home shop in Dhaka. A real store reads
// these from its own tables.

export interface ShopVariant {
  id: string;
  sku: string;
  color?: string;
  size?: string;
  price: string;
  salePrice?: string;
  stock: number;
}

export interface ShopProduct {
  id: string;
  slug: string;
  name: string;
  descriptionHtml: string;
  category: string;
  material?: string;
  published: boolean;
  variants: ShopVariant[];
}

export const categories = [
  { code: 'clothing', label: 'Clothing' },
  { code: 't-shirt', label: 'T-Shirts', parentCode: 'clothing' },
  { code: 'polo', label: 'Polo Shirts', parentCode: 'clothing' },
  { code: 'hoodie', label: 'Hoodies', parentCode: 'clothing' },
  { code: 'home', label: 'Home' },
];

export const colors = { black: 'Black', white: 'White', red: 'Red', navy: 'Navy' };
export const sizes = { M: 'M', L: 'L', XL: 'XL' };

export const products: ShopProduct[] = [
  {
    id: '101',
    slug: 'classic-cotton-t-shirt',
    name: 'Classic Cotton T-Shirt',
    descriptionHtml: '<p>100% cotton, regular fit.</p><p>Machine wash cold.</p>',
    category: 't-shirt',
    material: 'cotton',
    published: true,
    variants: [
      {
        id: '101-BLK-M',
        sku: 'CT-BLK-M',
        color: 'black',
        size: 'M',
        price: '520.00',
        salePrice: '450.00',
        stock: 12,
      },
      {
        id: '101-BLK-L',
        sku: 'CT-BLK-L',
        color: 'black',
        size: 'L',
        price: '520.00',
        salePrice: '450.00',
        stock: 4,
      },
      { id: '101-RED-XL', sku: 'CT-RED-XL', color: 'red', size: 'XL', price: '520.00', stock: 7 },
      { id: '101-WHT-L', sku: 'CT-WHT-L', color: 'white', size: 'L', price: '520.00', stock: 0 },
    ],
  },
  {
    id: '102',
    slug: 'pique-polo-shirt',
    name: 'Piqué Polo Shirt',
    descriptionHtml: '<p>Breathable piqué cotton with a ribbed collar.</p>',
    category: 'polo',
    material: 'cotton',
    published: true,
    variants: [
      { id: '102-NVY-L', sku: 'PP-NVY-L', color: 'navy', size: 'L', price: '890.00', stock: 9 },
      { id: '102-NVY-XL', sku: 'PP-NVY-XL', color: 'navy', size: 'XL', price: '890.00', stock: 3 },
      { id: '102-BLK-XL', sku: 'PP-BLK-XL', color: 'black', size: 'XL', price: '950.00', stock: 5 },
    ],
  },
  {
    id: '103',
    slug: 'zip-hoodie',
    name: 'Zip Hoodie',
    descriptionHtml: '<p>Warm fleece hoodie for winter evenings.</p>',
    category: 'hoodie',
    published: true,
    variants: [
      { id: '103-BLK-L', sku: 'ZH-BLK-L', color: 'black', size: 'L', price: '1450.00', stock: 0 },
      {
        id: '103-BLK-XL',
        sku: 'ZH-BLK-XL',
        color: 'black',
        size: 'XL',
        price: '1450.00',
        stock: 0,
      },
    ],
  },
  {
    id: '104',
    slug: 'ceramic-tea-mug',
    name: 'Ceramic Tea Mug',
    descriptionHtml: '<p>350 ml mug, dishwasher safe.</p>',
    category: 'home',
    published: true,
    variants: [{ id: '104', sku: 'MUG-350', price: '250.00', stock: 40 }],
  },
  {
    id: '105',
    slug: 'graphic-t-shirt-draft',
    name: 'Graphic T-Shirt (draft)',
    descriptionHtml: '<p>Not published yet.</p>',
    category: 't-shirt',
    published: false,
    variants: [
      { id: '105-BLK-M', sku: 'GT-BLK-M', color: 'black', size: 'M', price: '600.00', stock: 10 },
    ],
  },
];

export const deliveryAreas = [
  {
    id: 'inside-dhaka',
    label: 'Inside Dhaka',
    fee: '60.00',
    days: [1, 2] as const,
    minimumOrder: '200.00',
  },
  { id: 'outside-dhaka', label: 'Outside Dhaka', fee: '120.00', days: [3, 5] as const },
];

export interface ShopOrder {
  number: string;
  status: 'pending' | 'confirmed' | 'shipped' | 'delivered' | 'cancelled';
  phone: string;
  customerName: string;
  address: string;
  lines: Array<{ variantId: string; quantity: number; unitPrice: string }>;
  deliveryArea: string;
  total: string;
  updatedAt: Date;
}

export const orders = new Map<string, ShopOrder>();
