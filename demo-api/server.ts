/**
 * Acme Orders API: a fictional service with four planted bugs, so you can watch the agent find them.
 *   BUG 1  quantity is only checked against the maximum, so 0 and negative quantities are accepted
 *   BUG 2  a coupon code longer than 12 characters crashes the handler (500)
 *   BUG 3  GET /orders/{id} drops createdAt from the response, breaking the contract
 *   BUG 4  DELETE /orders/{id} never checks the bearer token
 * Start with --fixed (or createApi({ fixed: true })) to serve a correct version.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';

const PRODUCTS = [
  { id: 'backpack', name: 'Trail Backpack', price: 249900 },
  { id: 'bottle', name: 'Steel Water Bottle', price: 79900 },
  { id: 'jacket', name: 'Rain Jacket', price: 399900 },
  { id: 'lamp', name: 'Camping Lamp', price: 129900 },
];
export const STAFF_TOKEN = 'demo-staff-token';

interface Order { id: string; productId: string; quantity: number; email: string; total: number; status: 'placed' | 'cancelled'; createdAt: string }

export function createApi({ fixed = false } = {}): Server {
  const orders = new Map<string, Order>();

  const send = (res: ServerResponse, status: number, body?: unknown) => {
    res.writeHead(status, body === undefined ? {} : { 'content-type': 'application/json' });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  };
  const readJson = async (req: IncomingMessage) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    return raw ? JSON.parse(raw) : undefined;
  };

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://x');
      const m = url.pathname.match(/^\/orders\/([^/]+)$/);

      if (req.method === 'GET' && url.pathname === '/products') return send(res, 200, PRODUCTS);

      if (req.method === 'POST' && url.pathname === '/orders') {
        let b: Record<string, unknown>;
        try {
          b = await readJson(req);
        } catch {
          return send(res, 400, { error: 'Body must be valid JSON' });
        }
        if (!b || typeof b !== 'object' || Array.isArray(b)) return send(res, 400, { error: 'Body must be an object' });
        const allowed = ['productId', 'quantity', 'email', 'couponCode'];
        const extra = Object.keys(b).find((k) => !allowed.includes(k));
        if (extra) return send(res, 400, { error: `Unknown field ${extra}` });
        const product = PRODUCTS.find((p) => p.id === b.productId);
        if (!product) return send(res, 400, { error: 'productId is invalid' });
        const q = b.quantity;
        if (!Number.isInteger(q)) return send(res, 400, { error: 'quantity must be an integer' });
        const tooLow = fixed ? (q as number) < 1 : false; // BUG 1: lower bound forgotten
        if (tooLow || (q as number) > 10) return send(res, 400, { error: 'quantity must be between 1 and 10' });
        if (typeof b.email !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(b.email) || b.email.length > 80)
          return send(res, 400, { error: 'email is invalid' });
        let discount = 0;
        if (b.couponCode !== undefined) {
          if (typeof b.couponCode !== 'string' || !/^[A-Z0-9]+$/.test(b.couponCode) || b.couponCode.length < 4)
            return send(res, 400, { error: 'couponCode is invalid' });
          if (fixed && b.couponCode.length > 12) return send(res, 400, { error: 'couponCode is too long' });
          // BUG 2: codes over 12 chars hit a lookup table that assumes the length was validated
          const table: Record<number, string[]> = { 4: [], 5: [], 6: ['SAVE10'], 7: [], 8: [], 9: [], 10: [], 11: [], 12: [] };
          discount = table[b.couponCode.length].includes(b.couponCode) ? 10 : 0;
        }
        const order: Order = {
          id: randomUUID(),
          productId: product.id,
          quantity: q as number,
          email: b.email,
          total: Math.round((product.price * (q as number) * (100 - discount)) / 100),
          status: 'placed',
          createdAt: new Date().toISOString(),
        };
        orders.set(order.id, order);
        return send(res, 201, order);
      }

      if (m && req.method === 'GET') {
        const o = orders.get(m[1]);
        if (!o) return send(res, 404, { error: 'Order not found' });
        if (fixed) return send(res, 200, o);
        const { createdAt: _dropped, ...rest } = o; // BUG 3: serializer leaves out createdAt
        return send(res, 200, rest);
      }

      if (m && req.method === 'DELETE') {
        const authed = req.headers.authorization === `Bearer ${STAFF_TOKEN}`;
        if (fixed && !authed) return send(res, 401, { error: 'Unauthorized' }); // BUG 4: check missing when !fixed
        const o = orders.get(m[1]);
        if (!o) return send(res, 404, { error: 'Order not found' });
        o.status = 'cancelled';
        return send(res, 204);
      }

      return send(res, 404, { error: 'Not found' });
    } catch (err) {
      return send(res, 500, { error: 'Internal Server Error', detail: (err as Error).message });
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const fixed = process.argv.includes('--fixed');
  const port = Number(process.env.PORT ?? 3000);
  createApi({ fixed }).listen(port, () => console.log(`Acme Orders API (${fixed ? 'fixed' : 'with planted bugs'}) on http://localhost:${port}`));
}
