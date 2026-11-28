# TechHub Backend

Node.js + Express + **Prisma (PostgreSQL)** REST API for the TechHub e-commerce app
(products, cart, orders, admin analytics). Consumed by the React frontend in `../Frontend`.

## Tech Stack

- Node.js + Express 5 + TypeScript (run with `tsx`)
- Prisma ORM 7 (`prisma-client` generator → `generated/prisma`) with **PostgreSQL** via `@prisma/adapter-pg`
- JWT (httpOnly cookie auth) + bcrypt password hashing
- express-validator, multer (in-memory parsing) + Supabase Storage (product images), slugify, dotenv

## Setup & Run

```bash
npm install
npx prisma generate        # after schema changes (client → generated/prisma, gitignored)
npx prisma migrate deploy  # apply pending migrations (or `db push` for local dev)
npm run seed:admin         # create/update the admin user
npm run dev                # tsx watch app.ts
npm run typecheck          # tsc --noEmit
```

### Environment (`.env`)

| Var | Purpose |
|-----|---------|
| `DATABASE_URL` | `postgresql://user:pass@localhost:5432/techhub` |
| `JWT_SECRET_KEY` | JWT signing secret |
| `PORT` | default 3000 |
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_KEY` | Supabase API key (use a service role key for server uploads/deletes) |
| `SUPABASE_BUCKET` | Storage bucket name (default `products`, must be public) |
| `ADMIN_NAME/PHONE/EMAIL/PASSWORD/ADDRESS` | values used by `seed:admin` |
| `ESEWA_ENV` | `test` (default) or `production` |
| `ESEWA_PRODUCT_CODE` | eSewa merchant code (`EPAYTEST` in test) |
| `ESEWA_SECRET_KEY` | eSewa HMAC secret (server-only; never expose to the frontend) |
| `ESEWA_SUCCESS_URL` / `ESEWA_FAILURE_URL` | optional redirect overrides (default `<frontend>/payment/success|failure`) |
| `ESEWA_FORM_URL` / `ESEWA_STATUS_URL` | optional gateway URL overrides |

## Architecture

```
app.ts                      Express app and route mounting
prisma/schema.prisma        Data models (User, Product, Cart/CartItem, Order/OrderItem)
prisma.config.ts            Prisma CLI config (reads DATABASE_URL)
seedAdmin.ts                Seeds/updates the admin user (Prisma)
src/
  config/prisma.ts          PrismaClient singleton with PrismaPg adapter
  config/supabase.ts        Supabase client + bucket config
  controllers/              users, products (+orders), cart, admin (stats via raw SQL)
  middlewares/              auth, adminAuth (JWT), multer (in-memory file parsing)
  routes/                   users, products, cart, order, admin
  services/storage.service.ts  Supabase Storage upload/delete helpers
  types/express.d.ts        AuthUser type on req.user
```

## API Endpoints

| Method | Path | Auth | Notes |
|--------|------|------|-------|
| POST | `/api/users/register` | – | name, phone, email, password, address |
| POST | `/api/users/login` | – | sets `token` cookie |
| POST | `/api/users/admin-login` | – | requires role `admin` |
| GET/PUT | `/api/users/profile` | user | profile read/update |
| POST | `/api/users/logout` | user | clears cookie |
| GET | `/api/products` | – | `?search=` (name/category/type) |
| POST | `/api/products` | admin | multipart, `image` optional |
| GET | `/api/products/suggestions` | – | `?q=` → name suggestions |
| GET | `/api/products/:slug-:id` | – | single product |
| PUT/DELETE | `/api/products/:id` | admin | delete cascades cart items, nulls order items |
| GET | `/api/products/category/:category` | – | |
| GET | `/api/cart` | user | |
| POST | `/api/cart/add` | user | `{ productId }` (increments qty if present) |
| PATCH | `/api/cart/update` | user | `{ productId, quantity }` (0 removes) |
| DELETE | `/api/cart/remove/:productId` | user | |
| DELETE | `/api/cart/clear` | user | |
| POST/GET | `/api/orders` | user | create order / list own orders (admin: all) |
| GET | `/api/orders/:id` | user | |
| PUT | `/api/orders/:id` | admin | `{ orderStatus?, paymentStatus? }` |
| POST | `/api/payments/esewa/initiate` | user | `{ items, shippingAddress }` → signed eSewa form fields |
| POST | `/api/payments/esewa/verify` | user | `{ data }` → verifies with eSewa, creates paid order |
| POST | `/api/payments/esewa/cancel` | user | `{ transactionUuid }` → cancels a pending intent |
| GET | `/api/admin/stats` | admin | `?days=7\|30\|90` (default 30) |
| GET | `/api/admin/users` | admin | customers + orderCount/totalSpent |

Auth: JWT in httpOnly cookie (`token`) or `Authorization: Bearer <token>`.

## Database Schema Notes

- `User.role` is a String with default `"user"` (values `user`/`admin`)
- `OrderItem.productId` is nullable (`onDelete: SetNull`) — deleting a product keeps order
  history (stats show "Deleted product")
- `CartItem` cascades when a product or cart is deleted; `Cart.userId` is unique (1 cart/user)
- Order/payment statuses are plain strings: `pending|accepted|preparing|on the way|delivered|cancelled`,
  `esewa|khalti|cod`, `paid|unpaid`

## API Compatibility Contract (important)

The frontend expects the old Mongoose shapes. Controllers keep this by:
- returning `_id` (stringified numeric `id`) alongside `id`
- populating `userId` and `order/cart item.productId` as objects
- order `_id` is a string (frontend does `_id.slice(-8)` for display)

## eSewa ePay v2

The eSewa flow is intentionally split so an order is **never** created until the
payment is confirmed:

1. Checkout calls `POST /api/payments/esewa/initiate`. The backend validates the
   items against the database, recomputes the price, creates a `PaymentIntent`
   (status `pending`) and returns signed form fields. The secret key and
   signature are generated server-side; the client cannot change the amount.
2. The browser POSTs those fields to eSewa.
3. eSewa redirects to `/payment/success?data=...`. The success page sends `data`
   to `POST /api/payments/esewa/verify`, which:
   - verifies eSewa's response signature,
   - calls eSewa's transaction status API and requires `COMPLETE`,
   - matches the amount/transaction UUID to the pending intent,
   - only then creates the `Order` with `paymentStatus: "paid"` (in a transaction
     that also decrements stock) and marks the intent `completed`.
4. A failed/cancelled payment goes to `/payment/failure` and no order is created.

`PaymentIntent.transactionUuid` is unique, so repeated verification of the same
payment returns the already-created order instead of creating duplicates.
Abandoned intents stay `pending`; run the `add_payment_intent` migration before
using the feature (`npx prisma migrate deploy`).

## Uploads

Multer parses uploads in memory (5MB limit, image types only). `src/services/storage.service.ts`
uploads the buffer to the configured Supabase Storage bucket and stores the public URL in the
`Product.image` column. Replacing or deleting a product removes the old Supabase object. The
bucket must exist and be public (or served via signed URLs if made private).

## Admin Analytics

- `GET /api/admin/stats?days=N` returns `salesByDay` (N daily points, non-cancelled orders)
  and `previousPeriodRevenue` (same window before, for trend comparison)
- Frontend `components/admin/RevenueChart.tsx` renders a dependency-free SVG area/line
  chart with hover tooltips; `AdminDashboard.tsx` has 7D/30D/90D toggle + trend badge

---

## Work History (this project's migration)

1. **MongoDB → PostgreSQL + Prisma** (full rewrite of `src/`):
   - `prisma/schema.prisma`: all models converted to relational schema
   - All controllers/middlewares rewritten from Mongoose to Prisma Client
   - Admin stats/customers use raw SQL (`$queryRaw`) — per-day sales, top products, customers
   - Deleted Mongoose models, `db.config.ts`, and the `mongoose` dependency;
     removed `DB_CONNECTION_STRING` from `.env`
   - Prisma 7 requires the driver adapter: `new PrismaClient({ adapter: new PrismaPg(...) })`
     (see `src/config/prisma.ts`) — `new PrismaClient()` without an adapter will not work
2. **Image upload fix**: files were written to `src/uploads` but served from the non-existent
   root `uploads/` — now both use the same `uploadDir`
3. **Revenue analytics graph**: backend `days` window + previous-period revenue;
   frontend SVG `RevenueChart` with range toggle and trend badge
4. **Data safety rules**: see `AGENTS.md` — never delete user data; test-data cleanup must be
   scoped to the exact rows the current session created (verify with a `findMany`/`count` first)

## Known Gaps

- No automated tests; smoke-tested manually (register/login/products/cart/orders/stats)
- Khalti checkout still uses the old direct-order path; only eSewa is verified online
