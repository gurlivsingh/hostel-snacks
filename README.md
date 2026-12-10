# Hostel Snacks

A small online store for a hostel snack room. Customers browse, pay by UPI, and collect their order from the owner's room. The owner runs everything from `/admin`.

- **Customer site:** `/`. Menu, search and filters, product pages, cart, checkout, order tracking.
- **Owner panel:** `/admin`. Stock (the home page), orders, products, analytics, settings. There is no public link to it; only the owner's username and password get in.

## How it works

| Part | Tech |
|---|---|
| `web/` | React 19, TypeScript, Vite, Tailwind CSS v4, React Router |
| `server/` | Node + Express 5 (TypeScript), Prisma 7, PostgreSQL, Socket.IO, Cloudinary (optional) |

In production, one Node process serves both the API (`/api/...`) and the built website (`web/dist`). There is no separate frontend host and no CORS setup, and the owner's login cookie stays same-origin.

### Payments: UPI, checked by you

1. The customer places an order with their name and mobile number.
2. Their order page shows a **UPI QR code with the exact amount and order ID filled in**, plus a "Pay in UPI app" button for phones and your UPI ID to copy.
3. After paying, they type the **12-digit UPI reference number** (UTR) from their payment app and press "I've paid".
4. You get a live alert (with an optional sound). Open the order, find that amount and reference in your UPI app, and press **Payment received**. If it's not there, press **Not received**.
5. Only then does the customer see the pickup room, and you move the order through Preparing → Ready → Completed. Their page updates live.

A reference number can only be used for one order, so the same payment can't be claimed twice. The site can't see your bank account, though, so **always check your UPI app before confirming**. Refunds are manual: if you cancel an order that was paid, send the money back by UPI yourself.

### Stock is yours to change

Orders never change stock. You update it on the **Stock** page (the admin home):

- **− / +** next to each product: remove or add one unit, saved instantly.
- **Stack icon:** add or remove several at once, with an optional note ("bought from wholesaler", "damaged").
- **Count everything:** type the real count for every product and save in one go.
- **History** at the bottom: every change with its time and before → after numbers.

Customers can't order more than the stock you've set, and the menu shows "Out of stock" / "Only N left" from your numbers, live.

### Where product details are

- **Customers:** tap any product card on the menu. It opens `/product/<id>` with the photo, price, MRP, description, stock status and an Add button. Search, the category chips and the "In stock only" filter are on the menu page.
- **Owner:** `/admin` → **Products** to add, edit (name, price, MRP, photo, description, category, featured, low-stock alert) or delete products. A product with past orders can't be deleted; untick **Visible to customers** to hide it instead. `/admin` itself is the **Stock** page.

## Run it locally

Requirements: **Node 22.12+** (24 recommended).

```powershell
npm install
```

**1. Database.** Use any PostgreSQL 14+. For a zero-setup local database:

```powershell
npm run db
```

This downloads a portable PostgreSQL into `devdb/` and runs it on port 5433 (database `snacks`). Leave it running.

> **Windows:** the bundled PostgreSQL fails (error 3221225734) if the folder path is very long. If that happens, copy the `devdb` folder somewhere short such as `C:\devdb`, then run `npm install` and `node index.mjs` there.

**2. Config.** Copy `server/.env.example` to `server/.env` and fill in `JWT_SECRET`, `ADMIN_USERNAME` and `ADMIN_PASSWORD`. The file explains each value.

**3. Tables, starter menu and owner account.**

```powershell
npx -w server prisma migrate deploy
```

```powershell
npm run seed -w server
```

```powershell
npm run admin -w server
```

The seed adds the 6 categories and 24 products from the owner's Notion stock table (prices and quantities), with MRPs from the rate list. It only runs on an empty database, so it never overwrites your edits. Update the counts on the Stock page before opening.

**4. Start.** Run each command in its own terminal:

```powershell
npm run dev:server
```

```powershell
npm run dev:web
```

Open http://localhost:5173 for the store and http://localhost:5173/admin for the owner panel.

**5. First-time owner setup** (the Stock page shows a checklist):

1. **Settings:** set the hostel name, **pickup room number** and **your UPI ID** (plus the name on the account). The store can't open without the room number and UPI ID. Customers only see the room after you confirm their payment.
2. **Stock → Count everything:** type what's on the shelf and save.
3. **Stock → Open store.** **Pause orders** closes it again, for example while you're out.

## Cloudinary (product photos, optional)

Create a free Cloudinary account, copy the **API environment variable** (`cloudinary://…`) from the console into `CLOUDINARY_URL`, and restart. The upload button in Products then works. Without it, you can still paste an `https://` image link.

## Deploy on Render

1. Push this folder to a GitHub repository. `.env` files are git-ignored. Never commit them.
2. **New → PostgreSQL.** Copy its **Internal Database URL**.
3. **New → Web Service** from the repo:
   - **Runtime:** Node
   - **Build command:** `npm ci --include=dev && npm run build`
   - **Start command:** `npm start`. This applies pending migrations, seeds an empty database, then starts the server.
   - **Environment:**
     - `NODE_VERSION=24`
     - `NODE_ENV=production`
     - `DATABASE_URL` (the internal URL)
     - `JWT_SECRET`
     - `ADMIN_USERNAME`
     - `ADMIN_PASSWORD` (a long one: it's the only thing guarding the owner panel)
     - optionally `CLOUDINARY_URL`
4. Deploy, then sign in at `https://<service>.onrender.com/admin`. The owner account is created on first start. You can then delete `ADMIN_PASSWORD` from the environment.
5. In **Settings**, add the room number and your UPI ID, then open the store.

**Plans:** Render's **free** web services sleep after inactivity, so the first visitor waits about a minute and live order alerts drop while the service is asleep. Free PostgreSQL databases **expire after 30 days**. For a real store, use a paid web service (always on) and a paid database (backups).

Database changes: edit `server/prisma/schema.prisma`, then run `npx -w server prisma migrate dev --name <change>` locally and commit the new migration folder. Render applies it on the next deploy.

## Tests

The server tests run real flows against a real PostgreSQL. Each run creates a temporary database and drops it afterwards.

Point the tests at any PostgreSQL server; they need the `postgres` maintenance database:

```powershell
$env:TEST_DATABASE_URL = "postgresql://postgres:postgres@localhost:5433/postgres"; npm test
```

Without `TEST_DATABASE_URL`, the tests start their own temporary PostgreSQL on port 5434.

**What the tests cover:**

- owner login: every admin API refuses requests without it, rate limit on wrong passwords, CSRF header
- closed store, missing room number or UPI ID
- server-side prices, totals and stock limits at checkout
- the UPI flow: owner alerted only after the reference is sent, 12-digit check, one reference per order, confirm once, pickup room only after confirmation
- orders never change stock
- cancelling unpaid and paid orders
- order filters and search by UPI reference
- order status moves forward only and reaches the customer live
- stock edits: never negative, stale edits refused, history recorded
- product delete protection; sales totals match

Type-check everything with `npm run typecheck -w server` and `npx -w web tsc --noEmit`.

**Manual end-to-end check:**

1. In Settings, add your UPI ID. Order something cheap from your phone and pay it with the "Pay in UPI app" button (or from a laptop, scan the QR). Type the UPI reference and press "I've paid".
2. The admin shows "1 payment to check". Find the payment in your UPI app and press **Payment received**. The customer's page shows the pickup room.
3. Move the order to Preparing → Ready → Completed; the customer's page updates live.
4. Stock didn't change; use − / + on the Stock page.

## Security notes

- Secrets live only in environment variables. No payment keys exist: money goes straight from the customer's UPI app to yours, and you confirm each payment yourself.
- Prices and totals are always worked out on the server from the database, never trusted from the browser.
- There's no public link to `/admin`, it's marked `noindex` for search engines, and there is no sign-up: only the account created from `ADMIN_USERNAME` / `ADMIN_PASSWORD` can sign in.
- The owner session is an httpOnly, SameSite=Lax cookie (Secure in production). Admin writes also need a custom request header.
- Rate limits are set high enough for a whole hostel sharing one Wi-Fi IP, but still cap login guessing (10 failed attempts per 15 minutes).
- Helmet sets security headers, including a CSP that only loads scripts from this site, and fonts from the font hosts. Images may come from any `https://` link, so pasted product photo links work.

## About the prices

The rate list sells most items **above** their printed MRP. In India, selling packaged goods above MRP generally breaches the Legal Metrology (Packaged Commodities) Rules. The site shows the MRP honestly next to your price, and crosses it out only when your price is lower. Consider pricing at or below MRP; you can change prices any time in **Products**.
