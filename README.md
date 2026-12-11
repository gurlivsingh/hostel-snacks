# Hostel Snacks

A small online store for a hostel snack room. Customers browse, pay by UPI, and collect their order from the owner's room. The owner runs everything from `/admin`.

- **Customer site:** `/`. Menu, search and filters, product pages, cart, checkout, order tracking.
- **Owner panel:** `/admin`. Stock (the home page), orders, products, analytics, settings. There is no public link to it; only the owner's account gets in.

## How it works

| Part | What it is |
|---|---|
| `web/` | The website: React 19, TypeScript, Vite, Tailwind CSS v4. Hosted free on **GitHub Pages**. |
| `supabase/schema.sql` | The whole back end: tables, security rules and one database function per action. Runs on **Supabase** (free plan). |
| `devdb/` | A local PostgreSQL and the tests for `schema.sql`. Not deployed. |

There is no server of our own. The website calls the database functions directly with Supabase's public key. That is safe because the key can do nothing except call those functions, and each one checks its inputs and who is asking. Product photos go to Supabase Storage.

### Payments: UPI, checked by you

1. The customer places an order with their name and mobile number.
2. Their order page shows a **UPI QR code with the exact amount and order ID filled in**.
3. After paying, they type the **name on their UPI account** and press "I've paid". The page then shows the pickup room and asks them to bring their payment screenshot.
4. That places the order. The admin page gets a live alert (with an optional sound) with their name, UPI name and items. There is no confirm step.
5. Optionally move the order through Preparing → Ready → Completed. Their page updates within a few seconds.

**WhatsApp alerts.** You can also get each paid order on WhatsApp, even with the admin page closed. In admin **Settings → WhatsApp alerts**: save +34 644 91 96 80 (CallMeBot, free for personal use) in your contacts, send it "I allow callmebot to send me messages", paste the key it replies with, save, and press **Send test message**. The database sends the alert itself (Supabase `pg_net`), and the key never reaches the browser. CallMeBot sees each alert's text (order, name, phone, items).

The site can't see your bank account and anyone can press "I've paid", so **check their screenshot (or your UPI app) before handing over snacks**. There is no limit on unpaid orders per phone; only a store-wide cap of 60 orders per 10 minutes against floods. Refunds are manual: if you cancel an order that was paid, send the money back by UPI yourself.

### Stock is yours to change

Every sale takes its items out of stock by itself: a website order when the customer presses "I've paid", an offline sale when you record it. Cancelling or removing an order puts back exactly what it took. Everything else you change on the **Stock** page (the admin home):

- **− / +** next to each product: remove or add one unit, saved instantly.
- **Stack icon:** add or remove several at once, with an optional note ("bought from wholesaler", "damaged").
- **Count everything:** type the real count for every product and save in one go.
- **History** at the bottom: every change with its time and before → after numbers.

Customers can't order more than the stock you've set, and the menu shows "Out of stock" / "Only N left" from your numbers, live.

### Where product details are

- **Customers:** tap any product card on the menu. It opens `/product/<id>` with the photo, price, MRP, description, stock status and an Add button. Search, the category chips and the "In stock only" filter are on the menu page.
- **Owner:** `/admin` → **Products** to add, edit (name, price, MRP, photo, description, category, featured, low-stock alert) or delete products. A product with past orders can't be deleted; untick **Visible to customers** to hide it instead. `/admin` itself is the **Stock** page.

## Put it online (one-time setup)

**1. Supabase (database and owner login)**
1. Create a free account at supabase.com and a **New project**. Pick the region closest to you (Mumbai). Save the database password somewhere safe; the site doesn't need it.
2. **SQL Editor → New query:** paste all of `supabase/schema.sql` and press **Run**. This creates everything plus the starting menu: 6 categories and 24 products from the Notion stock table, with MRPs from the rate list.
3. **Authentication → Users → Add user → Create new user:** your email and a strong password, with **Auto Confirm User** ticked. This is your owner login.
4. Back in the **SQL Editor**, run this with your email, to make that login the owner:
   ```sql
   insert into public.admins (user_id) select id from auth.users where email = 'you@example.com';
   ```
5. **Authentication → Sign In / Providers:** turn **off** "Allow new users to sign up".
6. **Project Settings → API Keys:** copy the **publishable key** (`sb_publishable_…`). **Project Settings → Data API:** copy the **project URL**. Both are public by design. Never put the secret key in the website.

**2. GitHub Pages (the website)**
1. Repository **Settings → Secrets and variables → Actions → Variables:** add `SUPABASE_URL` (the project URL) and `SUPABASE_KEY` (the publishable key).
2. **Settings → Pages → Source: GitHub Actions.** On the free GitHub plan the repository must be public for Pages to work.
3. Every push to `main` builds and publishes the site (`.github/workflows/pages.yml`). It lives at `https://<username>.github.io/<repository>/`.

**3. Open the store**
1. Go to `…/admin` and sign in with the owner login.
2. **Settings:** set the hostel name, **pickup room number** and **your UPI ID** (plus the name on the account). The store can't open without the room number and UPI ID. Customers only see the room after you confirm their payment.
3. **Stock → Count everything:** type what's on the shelf and save.
4. **Stock → Open store.** **Pause orders** closes it again, for example while you're out.

**Free-plan limits.** GitHub Pages is always on, so the site opens instantly. Supabase pauses a free project after **a week with no activity**. If that happens, sign in to Supabase and press **Restore**; nothing is lost. Free projects have no automatic backups.

## Change the database later

`schema.sql` is for a **new** project. For later changes, write the SQL change (for example `alter table …` or `create or replace function …`), run it in the SQL Editor, and add it to `schema.sql` so a fresh setup matches. Run `npm test` first.

## Run it locally

Requirements: **Node 22.12+** (24 recommended).

```powershell
npm install
```

Copy `web/.env.example` to `web/.env.local` and fill in your Supabase project URL and publishable key. Then:

```powershell
npm run dev
```

Open http://localhost:5173 for the store and http://localhost:5173/admin for the owner panel. This uses your real Supabase database, so test orders show up in the real admin. Cancel them afterwards.

## Tests

`npm test` loads `supabase/schema.sql` into a throwaway database on a real PostgreSQL, with small stand-ins for Supabase's login, storage and live-update parts, and runs every rule as a customer, as a signed-in stranger and as the owner. It needs a PostgreSQL on `TEST_DATABASE_URL` (default `postgresql://postgres:postgres@localhost:5433/postgres`). For a local one, run this in another terminal and leave it running:

```powershell
npm run db
```

> **Windows:** the bundled PostgreSQL fails (error 3221225734) if the folder path is very long. If that happens, copy the `devdb` folder somewhere short such as `C:\devdb`, then run `npm install` and `node index.mjs` there.

**What the tests cover:**

- customers can't read orders, settings or stock history, change products, or call owner functions
- a signed-in account that isn't the owner gets nothing, and can't upload photos
- the store stays closed without a room number and UPI ID
- checkout: name, phone, cart shape and quantity checks; prices and totals from the database; stock limits
- the UPI flow: "I've paid" with a UPI name places the order and shows the pickup room
- "I've paid" and offline sales take stock out; cancelling or removing puts back exactly what was taken; order status only moves forward
- stock edits: never negative, stale edits refused, history recorded (including text like ₹ and −)
- products and categories: create, edit, protected delete, hidden products really hidden
- one phone number can place as many orders as it likes
- the WhatsApp alert: sent once when an order is paid, with the right text; the key is never returned to the browser

Type-check the website with `npx -w web tsc --noEmit`.

**Manual end-to-end check:**

1. In Settings, add your UPI ID. Order something cheap from your phone and scan the QR and pay. Type the name on your UPI account and press "I've paid"; the page shows the pickup room.
2. The admin shows a "New paid order" alert.
3. Move the order to Preparing → Ready → Completed; the customer's page follows within a few seconds.
4. Stock didn't change; use − / + on the Stock page.

## Security notes

- No secrets live in this repository or the website. The Supabase publishable key is public by design. No payment keys exist: money goes straight from the customer's UPI app to yours, and you confirm each payment yourself.
- The browser can't read or write any table except the public menu. Every action goes through a database function that checks its inputs. Prices and totals are always worked out in the database.
- Owner functions check that the signed-in account is listed in `public.admins`. Turn off sign-ups in Supabase anyway.
- There's no public link to `/admin`. Supabase limits repeated wrong passwords.
- Anti-spam: at most 3 unpaid orders per phone number per hour, and 60 new orders per 10 minutes for the whole store. Change the numbers in `create_order` if a real rush ever hits them.
- The owner's sign-in is kept in the browser's local storage. Sign out on shared computers.

## About the prices

The rate list sells most items **above** their printed MRP. In India, selling packaged goods above MRP generally breaches the Legal Metrology (Packaged Commodities) Rules. The site shows the MRP honestly next to your price, and crosses it out only when your price is lower. Consider pricing at or below MRP; you can change prices any time in **Products**.
