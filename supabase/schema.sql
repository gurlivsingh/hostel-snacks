-- Hostel Snacks: the whole back end, for Supabase.
-- Use: Supabase dashboard → SQL Editor → New query → paste this whole file → Run. Run it once, on a new project.
--
-- Security model
--  * Browsers never read or write tables directly. Every action is one of the functions below, which check every input.
--  * Customers (anon) can: read the menu, place an order, send the name on their UPI account, and look up an order with its ID + phone.
--  * The owner signs in with Supabase Auth. Only accounts listed in public.admins can run admin_* functions.
--  * Prices and totals always come from the database, never from the browser. Every sale takes its items out of stock (website orders when the customer presses "I've paid"); cancelling puts back exactly what it took.

begin;

-- ---------- Tables ----------
create type public."OrderStatus" as enum ('PENDING_PAYMENT', 'PLACED', 'PREPARING', 'READY', 'COMPLETED', 'CANCELLED');
create type public."InventoryType" as enum ('RESTOCK', 'ADJUSTMENT');

create table public.admins (user_id uuid primary key references auth.users (id) on delete cascade);

create table public."Category" (
  id text primary key default gen_random_uuid()::text,
  name text not null unique check (length(name) between 1 and 40),
  "sortOrder" int not null default 0,
  "createdAt" timestamptz not null default now()
);

create table public."Product" (
  id text primary key default gen_random_uuid()::text,
  name text not null check (length(name) between 1 and 80),
  description text not null default '' check (length(description) <= 500),
  price int not null check (price between 1 and 100000),
  mrp int check (mrp between 1 and 100000),
  stock int not null default 0 check (stock between 0 and 100000),
  "lowStockThreshold" int check ("lowStockThreshold" between 0 and 10000),
  "imageUrl" text check ("imageUrl" ~ '^https://' and length("imageUrl") <= 500),
  "isActive" boolean not null default true,
  "isFeatured" boolean not null default false,
  "categoryId" text not null references public."Category" (id),
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now()
);
create index on public."Product" ("categoryId");

-- What one item costs the owner (₹, paise allowed). Its own table because customers can read "Product".
create table public."ProductCost" (
  "productId" text primary key references public."Product" (id) on delete cascade,
  cost numeric(10,2) not null check (cost between 0 and 100000)
);

create table public."Order" (
  id text primary key default gen_random_uuid()::text,
  "orderNumber" text not null unique,
  "customerName" text not null,
  "customerPhone" text not null,
  "totalAmount" int not null,
  "orderStatus" public."OrderStatus" not null default 'PENDING_PAYMENT',
  "upiRef" text check (length("upiRef") <= 60), -- the name on the customer's UPI account, so the owner can spot the payment
  "paymentSubmittedAt" timestamptz,
  "paidAt" timestamptz,
  "preparingAt" timestamptz,
  "readyAt" timestamptz,
  "completedAt" timestamptz,
  "cancelledAt" timestamptz,
  "cancelReason" text,
  "acceptedAt" timestamptz, -- owner accepted it: only then does it count in sales
  source text not null default 'ONLINE' check (source in ('ONLINE', 'OFFLINE')), -- OFFLINE = sale the owner typed in by hand
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now()
);
create index on public."Order" ("orderStatus");
create index on public."Order" ("acceptedAt");
create index on public."Order" ("createdAt");
create index on public."Order" ("customerPhone");
create sequence public.order_number_seq; -- order numbers 001, 002, …

create table public."OrderItem" (
  id text primary key default gen_random_uuid()::text,
  "orderId" text not null references public."Order" (id) on delete cascade,
  "productId" text not null references public."Product" (id),
  "productNameSnapshot" text not null,
  "unitPriceSnapshot" int not null,
  "unitCostSnapshot" numeric(10,2), -- owner's cost when sold; null = no cost entered then
  quantity int not null check (quantity > 0),
  subtotal int not null
);
create index on public."OrderItem" ("orderId");
create index on public."OrderItem" ("productId");

create table public."InventoryTransaction" (
  id text primary key default gen_random_uuid()::text,
  "productId" text not null references public."Product" (id) on delete cascade,
  "transactionType" public."InventoryType" not null,
  quantity int not null,
  "previousStock" int not null,
  "newStock" int not null,
  note text check (length(note) <= 200),
  "orderId" text references public."Order" (id) on delete set null, -- set when an order took or returned this stock
  "createdAt" timestamptz not null default now()
);
create index on public."InventoryTransaction" ("productId", "createdAt");
create index on public."InventoryTransaction" ("orderId");
create index on public."InventoryTransaction" ("createdAt");

-- Money the owner spent buying stock (₹). Analytics shows the total as a negative "inventory cost".
create table public."InventoryPurchase" (
  id text primary key default gen_random_uuid()::text,
  amount numeric(10,2) not null check (amount > 0 and amount <= 1000000),
  note text not null default '' check (length(note) <= 200),
  "spentOn" date not null,
  "createdAt" timestamptz not null default now()
);
create index on public."InventoryPurchase" ("spentOn");

create table public."StoreSettings" (
  id int primary key default 1 check (id = 1),
  "storeName" text not null default 'Hostel Snacks',
  "logoUrl" text,
  "hostelName" text not null default '',
  "roomNumber" text not null default '',
  "pickupInstructions" text not null default '',
  "contactNumber" text not null default '',
  "upiId" text not null default '',
  "upiName" text not null default '',
  "isOpen" boolean not null default false,
  "lowStockThreshold" int not null default 5,
  "minOrderValue" int not null default 0,
  "alertPhone" text not null default '', -- WhatsApp number for "I've paid" alerts, with country code
  "alertKey" text not null default '',   -- CallMeBot API key; never sent to the browser
  "pushTopic" text not null default '',  -- secret ntfy.sh topic for phone notifications ('' = off); the random name is what keeps it private
  "updatedAt" timestamptz not null default now()
);
insert into public."StoreSettings" default values;

create function public.touch() returns trigger language plpgsql as $$
begin new."updatedAt" := now(); return new; end $$;
create trigger touch before update on public."Product" for each row execute function public.touch();
create trigger touch before update on public."Order" for each row execute function public.touch();
create trigger touch before update on public."StoreSettings" for each row execute function public.touch();

-- ---------- Helpers (not callable from the browser) ----------
create function public.is_admin() returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid())
$$;

create function public.require_admin() returns void language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Please sign in as the store owner.' using errcode = '42501'; end if;
end $$;

-- India has no daylight saving, so an IST date is always a fixed 24-hour window.
create function public.ist_today() returns date language sql stable as $$ select (now() at time zone 'Asia/Kolkata')::date $$;
create function public.ist_start(d date) returns timestamptz language sql immutable as $$ select d::timestamp at time zone 'Asia/Kolkata' $$;

/** "98765 43210", "+91 9876543210", "09876543210" -> "9876543210"; anything else -> ''. */
create function public.normalize_phone(p text) returns text language plpgsql immutable as $$
declare d text := regexp_replace(coalesce(p, ''), '\D', '', 'g');
begin
  if length(d) = 12 and d like '91%' then d := substr(d, 3); end if;
  if length(d) = 11 and d like '0%' then d := substr(d, 2); end if;
  return case when d ~ '^[6-9][0-9]{9}$' then d else '' end;
end $$;

/** "7", "007" or "#007" -> "007". */
create function public.clean_order_number(p text) returns text language plpgsql immutable as $$
declare v text := ltrim(trim(coalesce(p, '')), '#');
begin
  if v !~ '^[0-9]{1,9}$' then raise exception 'Enter a valid order number (like 007)'; end if;
  return lpad(v::int::text, 3, '0');
end $$;

-- Read a text / whole number / true-false field from a JSON object sent by the admin page, with a clear error.
create function public.j_text(p jsonb, k text, max_len int, label text) returns text language plpgsql immutable as $$
declare v text := trim(coalesce(p ->> k, ''));
begin
  if jsonb_typeof(p -> k) not in ('string', 'null') then raise exception '% must be text', label; end if;
  if length(v) > max_len then raise exception '% is too long (max % characters)', label, max_len; end if;
  return v;
end $$;

create function public.j_int(p jsonb, k text, min_v int, max_v int, label text) returns int language plpgsql immutable as $$
declare v text := p #>> array[k];
begin
  if v is null or trim(v) = '' then return null; end if;
  if v !~ '^-?[0-9]{1,9}$' then raise exception '% must be a whole number', label; end if;
  if v::int not between min_v and max_v then raise exception '% must be between % and %', label, min_v, max_v; end if;
  return v::int;
end $$;

create function public.j_bool(p jsonb, k text, fallback boolean) returns boolean language plpgsql immutable as $$
begin
  if p -> k is null then return fallback; end if;
  if jsonb_typeof(p -> k) <> 'boolean' then raise exception '% must be true or false', k; end if;
  return (p ->> k)::boolean;
end $$;

/** What a customer may see about their own order. Pickup room once they say they've paid (they show the screenshot there). */
create function public.public_order(o public."Order") returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'orderNumber', o."orderNumber", 'customerName', o."customerName", 'totalAmount', o."totalAmount",
    'orderStatus', o."orderStatus", 'upiRef', o."upiRef", 'createdAt', o."createdAt",
    'paymentSubmittedAt', o."paymentSubmittedAt", 'paidAt', o."paidAt", 'preparingAt', o."preparingAt",
    'readyAt', o."readyAt", 'completedAt', o."completedAt", 'cancelledAt', o."cancelledAt", 'cancelReason', o."cancelReason",
    'items', (select coalesce(jsonb_agg(jsonb_build_object('name', i."productNameSnapshot", 'unitPrice', i."unitPriceSnapshot",
                'quantity', i.quantity, 'subtotal', i.subtotal) order by i."productNameSnapshot"), '[]')
              from public."OrderItem" i where i."orderId" = o.id),
    'payTo', case when o."orderStatus" = 'PENDING_PAYMENT'
      then jsonb_build_object('upiId', s."upiId", 'upiName', coalesce(nullif(s."upiName", ''), s."storeName")) end,
    'pickup', case when o."upiRef" is not null and o."orderStatus" <> 'CANCELLED'
      then jsonb_build_object('storeName', s."storeName", 'hostelName', s."hostelName", 'roomNumber', s."roomNumber",
        'instructions', s."pickupInstructions", 'contactNumber', s."contactNumber") end)
  from public."StoreSettings" s where s.id = 1
$$;

create function public.admin_order_json(o public."Order") returns jsonb language sql stable security definer set search_path = public as $$
  select to_jsonb(o) || jsonb_build_object('items',
    (select coalesce(jsonb_agg(to_jsonb(i) order by i."productNameSnapshot"), '[]') from public."OrderItem" i where i."orderId" = o.id))
$$;

/** Cart lines from the browser, merged per product. Call only after create_order has validated the shape. */
create function public.cart_lines(p_items jsonb) returns table (pid text, qty int) language sql immutable as $$
  select e ->> 'productId', sum((e ->> 'quantity')::int)::int from jsonb_array_elements(p_items) e group by 1
$$;

-- ---------- Customer functions ----------
/** Everything the storefront needs: store status, categories and live availability. */
create function public.get_store() returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'store', jsonb_build_object('storeName', s."storeName", 'logoUrl', s."logoUrl", 'hostelName', s."hostelName",
      'contactNumber', s."contactNumber", 'isOpen', s."isOpen" and s."roomNumber" <> '' and s."upiId" <> '', 'minOrderValue', s."minOrderValue"),
    'categories', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) order by c."sortOrder", c.name), '[]') from public."Category" c),
    'products', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'description', p.description, 'price', p.price,
        'mrp', p.mrp, 'imageUrl', p."imageUrl", 'categoryId', p."categoryId", 'isFeatured', p."isFeatured", 'available', p.stock,
        'lowStock', p.stock > 0 and p.stock <= coalesce(p."lowStockThreshold", s."lowStockThreshold")) order by p.name), '[]')
      from public."Product" p where p."isActive"))
  from public."StoreSettings" s where s.id = 1
$$;

create function public.create_order(p_name text, p_phone text, p_items jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  s public."StoreSettings";
  o public."Order";
  r record;
  v_name text := trim(coalesce(p_name, ''));
  v_phone text := public.normalize_phone(p_phone);
  v_total int;
  v_try int := 0;
begin
  select * into s from public."StoreSettings" where id = 1;
  if not s."isOpen" then raise exception 'The store is closed right now, so new orders are paused.'; end if;
  if s."roomNumber" = '' or s."upiId" = '' then raise exception 'The store is not ready to take orders yet.'; end if;
  if length(v_name) < 2 then raise exception 'Enter your name'; end if;
  if length(v_name) > 60 then raise exception 'Name is too long'; end if;
  if v_phone = '' then raise exception 'Enter a valid 10-digit mobile number'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'Your cart is empty'; end if;
  if jsonb_array_length(p_items) = 0 then raise exception 'Your cart is empty'; end if;
  if jsonb_array_length(p_items) > 40 then raise exception 'Too many different items in one order'; end if;
  if exists (select 1 from jsonb_array_elements(p_items) e
             where jsonb_typeof(e -> 'productId') is distinct from 'string' or length(e ->> 'productId') > 40
                or jsonb_typeof(e -> 'quantity') is distinct from 'number' or (e ->> 'quantity') !~ '^([1-9]|[1-4][0-9]|50)$') then
    raise exception 'Your cart has an item that cannot be ordered. Please refresh the page and try again.';
  end if;

  -- shortcut: one store-wide flood limit instead of per-IP rate limiting (no server here); raise it if a real rush hits it.
  if (select count(*) from public."Order" where "createdAt" > now() - interval '10 minutes') >= 60 then
    raise exception 'The store is very busy right now. Please try again in a few minutes.';
  end if;

  for r in select l.qty, p.id, p.name, p.stock, p."isActive" from public.cart_lines(p_items) l left join public."Product" p on p.id = l.pid loop
    if r.id is null then raise exception 'Some items in your cart are no longer sold. Please review your cart.'; end if;
    if not r."isActive" then raise exception '% is no longer available. Please remove it from your cart.', r.name; end if;
    if r.qty > r.stock then
      if r.stock > 0 then raise exception 'Only % × % left. Please update your cart.', r.stock, r.name; end if;
      raise exception '% is out of stock. Please remove it from your cart.', r.name;
    end if;
  end loop;

  select sum(p.price * l.qty) into v_total from public.cart_lines(p_items) l join public."Product" p on p.id = l.pid;
  if v_total < s."minOrderValue" then raise exception 'The minimum order value is ₹%.', s."minOrderValue"; end if;

  loop
    begin
      insert into public."Order" ("orderNumber", "customerName", "customerPhone", "totalAmount")
      values (lpad(nextval('public.order_number_seq')::text, 3, '0'),
              v_name, v_phone, v_total)
      returning * into o;
      exit;
    exception when unique_violation then -- order number collision: pick another
      v_try := v_try + 1;
      if v_try >= 5 then raise; end if;
    end;
  end loop;

  insert into public."OrderItem" ("orderId", "productId", "productNameSnapshot", "unitPriceSnapshot", "unitCostSnapshot", quantity, subtotal)
  select o.id, p.id, p.name, p.price, c.cost, l.qty, p.price * l.qty
  from public.cart_lines(p_items) l join public."Product" p on p.id = l.pid left join public."ProductCost" c on c."productId" = p.id;

  return jsonb_build_object('order', public.public_order(o), 'phone', v_phone);
end $$;

/**
 * Moves an order's items out of stock (p_take) or back in, recorded against the order. Taking never goes below 0.
 * Putting back returns exactly what this order still has out, so calling it again does nothing.
 * Returns how many items moved.
 */
create function public.move_order_stock(p_order_id text, p_take boolean, p_note text) returns int
language plpgsql volatile security definer set search_path = public as $$
declare
  r record;
  v_moved int := 0;
begin
  for r in
    select p.id, p.stock,
      case when p_take then least(l.qty, p.stock)
           else -(select coalesce(sum(t.quantity), 0) from public."InventoryTransaction" t where t."orderId" = p_order_id and t."productId" = p.id)::int
      end as qty
    from (select "productId", sum(quantity)::int qty from public."OrderItem" where "orderId" = p_order_id group by 1) l
    join public."Product" p on p.id = l."productId"
    order by p.id
    for update of p
  loop
    continue when r.qty <= 0;
    update public."Product" set stock = r.stock + case when p_take then -r.qty else r.qty end where id = r.id;
    insert into public."InventoryTransaction" ("productId", "transactionType", quantity, "previousStock", "newStock", note, "orderId")
    values (r.id, 'ADJUSTMENT', case when p_take then -r.qty else r.qty end, r.stock, r.stock + case when p_take then -r.qty else r.qty end, p_note, p_order_id);
    v_moved := v_moved + r.qty;
  end loop;
  return v_moved;
end $$;

/** "I've paid": the customer sends the name on their UPI account and the order is placed straight away (owner's choice:
    no payment check on the site; they look at the customer's screenshot at pickup). */
create function public.submit_payment(p_order_number text, p_phone text, p_upi_ref text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  o public."Order";
  v_name text := trim(regexp_replace(coalesce(p_upi_ref, ''), '\s+', ' ', 'g'));
begin
  if length(v_name) < 2 then raise exception 'Enter the name shown on your UPI account'; end if;
  if length(v_name) > 60 then raise exception 'Name is too long (max 60 characters)'; end if;
  select * into o from public."Order" where "orderNumber" = public.clean_order_number(p_order_number) and "customerPhone" = public.normalize_phone(p_phone);
  if not found then raise exception 'No order found with that order ID and mobile number.'; end if;
  update public."Order" set "upiRef" = v_name, "paymentSubmittedAt" = now(), "orderStatus" = 'PLACED', "paidAt" = now()
  where id = o.id and "orderStatus" = 'PENDING_PAYMENT' returning * into o;
  if not found then raise exception 'This order is no longer waiting for payment.'; end if;
  perform public.move_order_stock(o.id, true, 'Order ' || o."orderNumber");
  return public.public_order(o);
end $$;

create function public.track_order(p_order_number text, p_phone text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare o public."Order";
begin
  select * into o from public."Order" where "orderNumber" = public.clean_order_number(p_order_number) and "customerPhone" = public.normalize_phone(p_phone);
  if not found then raise exception 'No order found with that order ID and mobile number.'; end if;
  return public.public_order(o);
end $$;

-- ---------- Owner functions ----------
create function public.admin_me() returns text language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_admin();
  return (select email from auth.users where id = auth.uid());
end $$;

create function public.admin_dashboard() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare s public."StoreSettings";
begin
  perform public.require_admin();
  select * into s from public."StoreSettings" where id = 1;
  return jsonb_build_object(
    'isOpen', s."isOpen",
    'ordersToday', (select count(*) from public."Order" where "orderStatus" <> 'CANCELLED' and "acceptedAt" >= public.ist_start(public.ist_today())),
    'revenueToday', (select coalesce(sum("totalAmount"), 0) from public."Order" where "orderStatus" <> 'CANCELLED' and "acceptedAt" >= public.ist_start(public.ist_today())),
    'toConfirm', (select count(*) from public."Order" where "orderStatus" = 'PLACED'), -- paid, waiting for the owner to accept
    'toPack', (select count(*) from public."Order" where "orderStatus" in ('PLACED', 'PREPARING')),
    'ready', (select count(*) from public."Order" where "orderStatus" = 'READY'),
    'setup', jsonb_build_object('roomNumber', s."roomNumber" <> '', 'upiId', s."upiId" <> '', 'stockEntered', exists (select 1 from public."Product" where stock > 0)));
end $$;

create function public.admin_settings() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_admin();
  return (select to_jsonb(s) - 'alertKey' || jsonb_build_object('alertKeySet', s."alertKey" <> '') from public."StoreSettings" s where id = 1);
end $$;

create function public.admin_save_settings(p jsonb) returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_store text := public.j_text(p, 'storeName', 60, 'Store name');
  v_logo text := public.j_text(p, 'logoUrl', 500, 'Logo link');
  v_room text := public.j_text(p, 'roomNumber', 20, 'Room number');
  v_upi text := public.j_text(p, 'upiId', 100, 'UPI ID');
  v_open boolean := public.j_bool(p, 'isOpen', false);
  v_alert_phone text := regexp_replace(public.j_text(p, 'alertPhone', 20, 'WhatsApp number'), '[\s-]', '', 'g');
  v_alert_key text := public.j_text(p, 'alertKey', 100, 'CallMeBot key');
begin
  perform public.require_admin();
  if v_store = '' then raise exception 'Store name is required'; end if;
  if v_logo <> '' and v_logo !~ '^https://' then raise exception 'Image links must start with https://'; end if;
  if v_upi !~ '^$|^[a-zA-Z0-9.\-_]{2,99}@[a-zA-Z]{2,64}$' then raise exception 'Enter a UPI ID like name@okaxis'; end if;
  if v_open and (v_room = '' or v_upi = '') then raise exception 'Add the pickup room number and your UPI ID before opening the store.'; end if;
  if v_alert_phone ~ '^[6-9][0-9]{9}$' then v_alert_phone := '+91' || v_alert_phone; end if;
  if v_alert_phone !~ '^$|^\+[0-9]{10,15}$' then raise exception 'Enter the WhatsApp number with country code, like +91 98765 43210'; end if;
  if v_alert_key !~ '^[A-Za-z0-9]*$' then raise exception 'The CallMeBot key is only letters and numbers'; end if;
  update public."StoreSettings" set
    "storeName" = v_store, "logoUrl" = nullif(v_logo, ''), "roomNumber" = v_room, "upiId" = v_upi, "isOpen" = v_open,
    "hostelName" = public.j_text(p, 'hostelName', 80, 'Hostel name'),
    "pickupInstructions" = public.j_text(p, 'pickupInstructions', 500, 'Pickup instructions'),
    "contactNumber" = public.j_text(p, 'contactNumber', 20, 'Contact number'),
    "upiName" = public.j_text(p, 'upiName', 60, 'Name on the account'),
    "lowStockThreshold" = coalesce(public.j_int(p, 'lowStockThreshold', 0, 10000, 'Low-stock alert'), 5),
    "minOrderValue" = coalesce(public.j_int(p, 'minOrderValue', 0, 100000, 'Minimum order'), 0),
    "alertPhone" = v_alert_phone,
    "alertKey" = case when v_alert_key <> '' then v_alert_key else "alertKey" end -- blank = keep the saved key
  where id = 1;
  return public.admin_settings();
end $$;

/** One-tap "pause orders" / "open store" switch. */
create function public.admin_set_open(p_is_open boolean) returns void language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.require_admin();
  if p_is_open and exists (select 1 from public."StoreSettings" where id = 1 and ("roomNumber" = '' or "upiId" = '')) then
    raise exception 'Add the pickup room number and your UPI ID in Settings before opening the store.';
  end if;
  update public."StoreSettings" set "isOpen" = coalesce(p_is_open, false) where id = 1;
end $$;

create function public.admin_categories() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_admin();
  return (select coalesce(jsonb_agg(to_jsonb(c) || jsonb_build_object('_count', jsonb_build_object('products',
            (select count(*) from public."Product" p where p."categoryId" = c.id))) order by c."sortOrder", c.name), '[]')
          from public."Category" c);
end $$;

/** Creates a category when p_id is null, otherwise renames / reorders it. */
create function public.admin_save_category(p_id text, p_name text, p_sort_order int) returns void
language plpgsql volatile security definer set search_path = public as $$
declare v_name text := trim(coalesce(p_name, ''));
begin
  perform public.require_admin();
  if v_name = '' then raise exception 'Name is required'; end if;
  if length(v_name) > 40 then raise exception 'Name is too long (max 40 characters)'; end if;
  begin
    if p_id is null then
      insert into public."Category" (name, "sortOrder") values (v_name, greatest(0, least(coalesce(p_sort_order, 0), 1000)));
    else
      update public."Category" set name = v_name, "sortOrder" = greatest(0, least(coalesce(p_sort_order, 0), 1000)) where id = p_id;
      if not found then raise exception 'Category not found.'; end if;
    end if;
  exception when unique_violation then
    raise exception 'There is already a category called %.', v_name;
  end;
end $$;

create function public.admin_delete_category(p_id text) returns void language plpgsql volatile security definer set search_path = public as $$
declare n int;
begin
  perform public.require_admin();
  select count(*) into n from public."Product" where "categoryId" = p_id;
  if n > 0 then raise exception 'This category still has % product(s). Move or delete them first.', n; end if;
  delete from public."Category" where id = p_id;
end $$;

create function public.admin_products() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_admin();
  return (
    select coalesce(jsonb_agg(to_jsonb(p) || jsonb_build_object(
        'category', jsonb_build_object('name', c.name),
        'cost', (select pc.cost from public."ProductCost" pc where pc."productId" = p.id),
        '_count', jsonb_build_object('orderItems', (select count(*) from public."OrderItem" i where i."productId" = p.id)),
        'threshold', coalesce(p."lowStockThreshold", s."lowStockThreshold"),
        'lowStock', p.stock > 0 and p.stock <= coalesce(p."lowStockThreshold", s."lowStockThreshold"))
      order by c."sortOrder", c.name, p.name), '[]')
    from public."Product" p join public."Category" c on c.id = p."categoryId" cross join public."StoreSettings" s where s.id = 1);
end $$;

/**
 * Stock changes, all-or-nothing with row locks. Each change: {productId, type: RESTOCK|ADJUSTMENT, delta | set, expected?}.
 * `expected` is the stock the owner saw; if it changed meanwhile (another tab or phone), the change is refused instead of overwriting it.
 */
create function public.apply_stock_changes(p_changes jsonb, p_note text) returns void
language plpgsql volatile security definer set search_path = public as $$
declare
  c jsonb;
  r record;
  v_expected int;
  v_new int;
  v_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  if jsonb_typeof(p_changes) is distinct from 'array' then raise exception 'No stock changes given'; end if;
  if jsonb_array_length(p_changes) not between 1 and 500 then raise exception 'Give between 1 and 500 stock changes'; end if;
  if length(v_note) > 200 then raise exception 'Note is too long (max 200 characters)'; end if;
  perform 1 from public."Product" where id in (select e ->> 'productId' from jsonb_array_elements(p_changes) e) order by id for update;
  for c in select e from jsonb_array_elements(p_changes) e loop
    if (c ->> 'type') is null or (c ->> 'type') not in ('RESTOCK', 'ADJUSTMENT') then raise exception 'Unknown stock change type'; end if;
    if (c ? 'delta') = (c ? 'set') then raise exception 'Give either a quantity to add/remove or a new count'; end if;
    select id, name, stock into r from public."Product" where id = c ->> 'productId';
    if not found then raise exception 'Product not found.'; end if;
    v_expected := public.j_int(c, 'expected', -1000000, 1000000, 'Expected stock');
    if v_expected is not null and v_expected <> r.stock then
      raise exception '%: stock was changed to % somewhere else while you were editing. Reload and try again.', r.name, r.stock;
    end if;
    v_new := case when c ? 'set' then public.j_int(c, 'set', 0, 100000, 'Stock') else r.stock + public.j_int(c, 'delta', -100000, 100000, 'Quantity') end;
    if v_new is null then raise exception 'Enter a quantity'; end if;
    if v_new < 0 then raise exception '%: stock cannot go below 0.', r.name; end if;
    if v_new > 100000 then raise exception '%: stock cannot be more than 100000.', r.name; end if;
    continue when v_new = r.stock;
    update public."Product" set stock = v_new where id = r.id;
    insert into public."InventoryTransaction" ("productId", "transactionType", quantity, "previousStock", "newStock", note)
    values (r.id, (c ->> 'type')::public."InventoryType", v_new - r.stock, r.stock, v_new, v_note);
  end loop;
end $$;

create function public.admin_adjust_stock(p_changes jsonb, p_note text default null) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.require_admin();
  perform public.apply_stock_changes(p_changes, p_note);
end $$;

/** Creates a product when p_id is null, otherwise updates it. Fields as on the product form, plus stock / expectedStock. */
create function public.admin_save_product(p_id text, p jsonb) returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_name text := public.j_text(p, 'name', 80, 'Name');
  v_image text := public.j_text(p, 'imageUrl', 500, 'Image link');
  v_price int := public.j_int(p, 'price', 1, 100000, 'Price');
  v_stock int := public.j_int(p, 'stock', 0, 100000, 'Stock');
  v_expected int := public.j_int(p, 'expectedStock', -1000000, 1000000, 'Expected stock');
  v_category text := p ->> 'categoryId';
  v_cost text := nullif(trim(p ->> 'cost'), ''); -- key missing = leave cost as it is; empty/null = remove it
  v_id text := p_id;
begin
  perform public.require_admin();
  if v_name = '' then raise exception 'Name is required'; end if;
  if v_cost !~ '^([0-9]{1,5}(\.[0-9]{1,2})?|100000)$' then raise exception 'Cost price must be a number like 25 or 25.50'; end if;
  if v_price is null then raise exception 'Price is required'; end if;
  if v_image <> '' and v_image !~ '^https://' then raise exception 'Image links must start with https://'; end if;
  if not exists (select 1 from public."Category" where id = v_category) then raise exception 'Choose a valid category.'; end if;
  if v_id is null then
    insert into public."Product" (name, description, price, mrp, "categoryId", "imageUrl", "isActive", "isFeatured", "lowStockThreshold")
    values (v_name, public.j_text(p, 'description', 500, 'Description'), v_price, public.j_int(p, 'mrp', 1, 100000, 'MRP'), v_category,
            nullif(v_image, ''), public.j_bool(p, 'isActive', true), public.j_bool(p, 'isFeatured', false),
            public.j_int(p, 'lowStockThreshold', 0, 10000, 'Low-stock alert'))
    returning id into v_id;
    if coalesce(v_stock, 0) > 0 then
      perform public.apply_stock_changes(jsonb_build_array(jsonb_build_object('productId', v_id, 'type', 'ADJUSTMENT', 'set', v_stock)), 'Opening stock');
    end if;
  else
    update public."Product" set
      name = v_name, description = public.j_text(p, 'description', 500, 'Description'), price = v_price,
      mrp = public.j_int(p, 'mrp', 1, 100000, 'MRP'), "categoryId" = v_category, "imageUrl" = nullif(v_image, ''),
      "isActive" = public.j_bool(p, 'isActive', true), "isFeatured" = public.j_bool(p, 'isFeatured', false),
      "lowStockThreshold" = public.j_int(p, 'lowStockThreshold', 0, 10000, 'Low-stock alert')
    where id = v_id;
    if not found then raise exception 'Product not found.'; end if;
    if v_stock is not null and v_expected is not null and v_stock <> v_expected then
      perform public.apply_stock_changes(jsonb_build_array(jsonb_build_object('productId', v_id, 'type', 'ADJUSTMENT', 'set', v_stock, 'expected', v_expected)), 'Edited in product form');
    end if;
  end if;
  if p ? 'cost' then
    if v_cost is null then delete from public."ProductCost" where "productId" = v_id;
    else insert into public."ProductCost" values (v_id, v_cost::numeric) on conflict ("productId") do update set cost = excluded.cost;
    end if;
  end if;
  return (select to_jsonb(x) from public."Product" x where id = v_id);
end $$;

create function public.admin_delete_product(p_id text) returns void language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.require_admin();
  if exists (select 1 from public."OrderItem" where "productId" = p_id) then
    raise exception 'This product has past orders, so it cannot be deleted. Untick "Visible to customers" to hide it instead.';
  end if;
  delete from public."Product" where id = p_id;
end $$;

create function public.admin_stock_history(p_product_id text default null, p_type text default null, p_take int default 50, p_skip int default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_admin();
  return jsonb_build_object(
    'rows', (select coalesce(jsonb_agg(x.j order by x."createdAt" desc), '[]') from (
      select to_jsonb(t) || jsonb_build_object('product', jsonb_build_object('name', p.name)) j, t."createdAt"
      from public."InventoryTransaction" t join public."Product" p on p.id = t."productId"
      where (p_product_id is null or t."productId" = p_product_id) and (p_type is null or t."transactionType"::text = p_type)
      order by t."createdAt" desc limit greatest(1, least(coalesce(p_take, 50), 200)) offset greatest(0, coalesce(p_skip, 0))) x),
    'total', (select count(*) from public."InventoryTransaction" t
      where (p_product_id is null or t."productId" = p_product_id) and (p_type is null or t."transactionType"::text = p_type)));
end $$;

/** The order-list tabs. */
create function public.order_in_tab(o public."Order", tab text) returns boolean language sql immutable as $$
  select case tab
    when 'all' then o."orderStatus" <> 'PENDING_PAYMENT' or o."upiRef" is not null -- everything except orders nobody paid for
    when 'confirm' then o."orderStatus" = 'PENDING_PAYMENT' and o."upiRef" is not null -- customer says they paid: owner checks the UPI app
    when 'new' then o."orderStatus" = 'PLACED'
    when 'preparing' then o."orderStatus" = 'PREPARING'
    when 'ready' then o."orderStatus" = 'READY'
    when 'completed' then o."orderStatus" = 'COMPLETED'
    when 'cancelled' then o."orderStatus" = 'CANCELLED'
    when 'unpaid' then o."orderStatus" = 'PENDING_PAYMENT' and o."upiRef" is null
  end
$$;

create function public.admin_orders(p_status text default 'all', p_from date default null, p_to date default null, p_q text default null, p_page int default 1)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_q text := trim(coalesce(p_q, ''));
  v_digits text := regexp_replace(coalesce(p_q, ''), '\D', '', 'g');
  v_tabs text[] := array['all', 'confirm', 'new', 'preparing', 'ready', 'completed', 'cancelled', 'unpaid'];
  v_page int := greatest(1, coalesce(p_page, 1));
begin
  perform public.require_admin();
  if not coalesce(p_status, 'all') = any (v_tabs) then raise exception 'Unknown order filter'; end if;
  if length(v_q) > 60 then raise exception 'Search is too long'; end if;
  return (
    with matching as (
      select o from public."Order" o
      where public.order_in_tab(o, coalesce(p_status, 'all'))
        and (p_from is null or o."createdAt" >= public.ist_start(p_from))
        and (p_to is null or o."createdAt" < public.ist_start(p_to + 1))
        and (v_q = '' or o."orderNumber" like '%' || upper(v_q) || '%' or o."customerName" ilike '%' || v_q || '%'
             or (v_digits <> '' and (o."customerPhone" like '%' || v_digits || '%' or coalesce(o."upiRef", '') like '%' || v_digits || '%'))))
    select jsonb_build_object(
      'orders', (select coalesce(jsonb_agg(public.admin_order_json(x.o) order by (x.o)."createdAt" desc), '[]')
                 from (select o from matching order by (o)."createdAt" desc limit 25 offset (v_page - 1) * 25) x),
      'total', (select count(*) from matching),
      'pageSize', 25,
      'counts', (select jsonb_object_agg(t, (select count(*) from public."Order" o where public.order_in_tab(o, t))) from unnest(v_tabs) t)));
end $$;

create function public.admin_order(p_id text) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare o public."Order";
begin
  perform public.require_admin();
  select * into o from public."Order" where id = p_id;
  if not found then raise exception 'Order not found.'; end if;
  return public.admin_order_json(o);
end $$;

/** Owner found the payment in their UPI app. */
create function public.admin_confirm_payment(p_id text) returns void language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.require_admin();
  update public."Order" set "orderStatus" = 'PLACED', "paidAt" = now() where id = p_id and "orderStatus" = 'PENDING_PAYMENT' and "upiRef" is not null;
  if not found then raise exception 'This order is not waiting for a payment check. It may have just changed, so please refresh.'; end if;
end $$;

/** Moves an order forward only: PLACED -> PREPARING -> READY -> COMPLETED (steps may be skipped). Leaving PLACED = the owner accepted it. */
create function public.admin_set_status(p_id text, p_status text) returns void language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.require_admin();
  if p_status = 'PREPARING' then
    update public."Order" set "orderStatus" = 'PREPARING', "preparingAt" = now(), "acceptedAt" = coalesce("acceptedAt", now()) where id = p_id and "orderStatus" = 'PLACED';
  elsif p_status = 'READY' then
    update public."Order" set "orderStatus" = 'READY', "readyAt" = now(), "acceptedAt" = coalesce("acceptedAt", now()) where id = p_id and "orderStatus" in ('PLACED', 'PREPARING');
  elsif p_status = 'COMPLETED' then
    update public."Order" set "orderStatus" = 'COMPLETED', "completedAt" = now(), "acceptedAt" = coalesce("acceptedAt", now()) where id = p_id and "orderStatus" in ('PLACED', 'PREPARING', 'READY');
  else
    raise exception 'Unknown order status';
  end if;
  if not found then raise exception 'This order cannot move to that status. It may have just changed, so please refresh.'; end if;
end $$;

/** Money is not moved automatically: if the customer paid, the owner refunds them by UPI. */
create function public.admin_cancel_order(p_id text, p_reason text) returns void language plpgsql volatile security definer set search_path = public as $$
declare
  v_reason text := trim(coalesce(p_reason, ''));
  v_number text;
begin
  perform public.require_admin();
  if length(v_reason) < 3 then raise exception 'Give a short reason for cancelling'; end if;
  if length(v_reason) > 200 then raise exception 'Reason is too long (max 200 characters)'; end if;
  update public."Order" set "orderStatus" = 'CANCELLED', "cancelledAt" = now(), "cancelReason" = v_reason
  where id = p_id and "orderStatus" in ('PENDING_PAYMENT', 'PLACED', 'PREPARING', 'READY')
  returning "orderNumber" into v_number;
  if not found then raise exception 'This order can no longer be cancelled. It may have just changed, so please refresh.'; end if;
  perform public.move_order_stock(p_id, false, 'Cancelled order ' || v_number);
end $$;

/**
 * Removes a completed order that was recorded by mistake: it becomes CANCELLED (so it leaves sales, but the record stays)
 * and the items it took out of stock go back. Returns how many items went back.
 */
create function public.admin_remove_order(p_id text, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  o public."Order";
  v_reason text := coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'Removed: recorded by mistake');
begin
  perform public.require_admin();
  if length(v_reason) > 200 then raise exception 'Reason is too long (max 200 characters)'; end if;
  update public."Order" set "orderStatus" = 'CANCELLED', "cancelledAt" = now(), "cancelReason" = v_reason
  where id = p_id and "orderStatus" = 'COMPLETED' returning * into o;
  if not found then raise exception 'Only completed orders can be removed. Refresh and try again.'; end if;
  return jsonb_build_object('itemsBack', public.move_order_stock(o.id, false, 'Removed order ' || o."orderNumber"));
end $$;

/** A sale made outside the website (cash or UPI in person). Counts in sales straight away and takes the items out of stock. */
create function public.admin_record_sale(p_name text, p_phone text, p_items jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  o public."Order";
  r record;
  v_name text := coalesce(nullif(trim(coalesce(p_name, '')), ''), 'Walk-in');
  v_phone text := public.normalize_phone(p_phone);
begin
  perform public.require_admin();
  if length(v_name) > 60 then raise exception 'Name is too long'; end if;
  if trim(coalesce(p_phone, '')) <> '' and v_phone = '' then raise exception 'Enter a valid 10-digit mobile number, or leave it empty'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Add at least one item'; end if;
  if jsonb_array_length(p_items) > 40 then raise exception 'Too many different items in one sale'; end if;
  if exists (select 1 from jsonb_array_elements(p_items) e
             where jsonb_typeof(e -> 'productId') is distinct from 'string' or length(e ->> 'productId') > 40
                or jsonb_typeof(e -> 'quantity') is distinct from 'number' or (e ->> 'quantity') !~ '^([1-9]|[1-4][0-9]|50)$')
     or (select count(distinct e ->> 'productId') from jsonb_array_elements(p_items) e) <> jsonb_array_length(p_items)
     or exists (select 1 from jsonb_array_elements(p_items) e left join public."Product" p on p.id = e ->> 'productId' where p.id is null) then
    raise exception 'One of the items cannot be recorded. Please refresh the page and try again.';
  end if;
  -- Each item may carry its own selling price (whole ₹, 0 = given free); otherwise the menu price is used.
  if exists (select 1 from jsonb_array_elements(p_items) e
             where coalesce(jsonb_typeof(e -> 'price'), 'null') <> 'null' and (e ->> 'price') !~ '^([0-9]{1,5}|100000)$') then
    raise exception 'Prices must be whole rupees between 0 and 100000';
  end if;
  select p.name, p.stock into r from jsonb_array_elements(p_items) e join public."Product" p on p.id = e ->> 'productId'
  where (e ->> 'quantity')::int > p.stock order by p.name limit 1;
  if found then raise exception 'Only % × % in stock. Fix the count on the Stock page first, then record the sale.', r.stock, r.name; end if;

  insert into public."Order" ("orderNumber", "customerName", "customerPhone", "totalAmount", "orderStatus", source, "paidAt", "acceptedAt", "completedAt")
  values (lpad(nextval('public.order_number_seq')::text, 3, '0'), v_name, v_phone, 0, 'COMPLETED', 'OFFLINE', now(), now(), now())
  returning * into o;
  insert into public."OrderItem" ("orderId", "productId", "productNameSnapshot", "unitPriceSnapshot", "unitCostSnapshot", quantity, subtotal)
  select o.id, p.id, p.name, x.price, c.cost, x.qty, x.price * x.qty
  from jsonb_array_elements(p_items) e
  join public."Product" p on p.id = e ->> 'productId'
  left join public."ProductCost" c on c."productId" = p.id
  cross join lateral (select coalesce((e ->> 'price')::int, p.price) price, (e ->> 'quantity')::int qty) x;
  update public."Order" set "totalAmount" = (select sum(subtotal) from public."OrderItem" where "orderId" = o.id) where id = o.id returning * into o;
  perform public.move_order_stock(o.id, true, 'Offline sale ' || o."orderNumber");
  return public.admin_order_json(o);
end $$;

/** Records money spent on stock. The date is the IST day it was spent (today if empty), never in the future. */
create function public.admin_add_purchase(p_amount numeric, p_note text, p_spent_on date) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.require_admin();
  if p_amount is null or p_amount <= 0 or p_amount > 1000000 then raise exception 'Enter the amount you spent, between ₹0.01 and ₹10,00,000'; end if;
  if p_amount <> round(p_amount, 2) then raise exception 'The amount can have at most 2 digits after the point'; end if;
  if length(trim(coalesce(p_note, ''))) > 200 then raise exception 'Note is too long (max 200 characters)'; end if;
  if p_spent_on > public.ist_today() then raise exception 'The date cannot be in the future'; end if;
  insert into public."InventoryPurchase" (amount, note, "spentOn") values (p_amount, trim(coalesce(p_note, '')), coalesce(p_spent_on, public.ist_today()));
end $$;

create function public.admin_delete_purchase(p_id text) returns void language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.require_admin();
  delete from public."InventoryPurchase" where id = p_id;
  if not found then raise exception 'That entry was already removed.'; end if;
end $$;

/** Sales = orders the owner accepted (website or offline) that were not cancelled, counted on the IST day they were accepted. */
create function public.admin_analytics(p_from date default null, p_to date default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_to date := coalesce(p_to, public.ist_today());
  v_from date := coalesce(p_from, coalesce(p_to, public.ist_today()) - 29);
  v_today date := public.ist_today();
begin
  perform public.require_admin();
  if v_to - v_from + 1 not between 1 and 366 then raise exception 'Choose a date range between 1 day and 1 year.'; end if;
  return (
    with paid as (
      select * from public."Order" where "acceptedAt" is not null and "orderStatus" <> 'CANCELLED'
    ), in_range as (
      select * from paid where "acceptedAt" >= public.ist_start(v_from) and "acceptedAt" < public.ist_start(v_to + 1)
    ), items as ( -- cost: the one saved at sale time, else today's cost price (so older sales get a profit once costs are entered)
      select i.*, p.name as product_name, c.name as category_name, o."acceptedAt",
        i.subtotal - coalesce(i."unitCostSnapshot", pc.cost) * i.quantity as profit
      from public."OrderItem" i join in_range o on o.id = i."orderId"
      join public."Product" p on p.id = i."productId" join public."Category" c on c.id = p."categoryId"
      left join public."ProductCost" pc on pc."productId" = i."productId"
    ), purchases as (
      select * from public."InventoryPurchase" where "spentOn" between v_from and v_to
    )
    select jsonb_build_object(
      'today', (select jsonb_build_object('revenue', coalesce(sum("totalAmount"), 0), 'orders', count(*)) from paid where "acceptedAt" >= public.ist_start(v_today)),
      'week', (select jsonb_build_object('revenue', coalesce(sum("totalAmount"), 0), 'orders', count(*)) from paid where "acceptedAt" >= public.ist_start(v_today - 6)),
      'month', (select jsonb_build_object('revenue', coalesce(sum("totalAmount"), 0), 'orders', count(*)) from paid where "acceptedAt" >= public.ist_start(date_trunc('month', v_today)::date)),
      'allTimeOrders', (select count(*) from paid),
      'range', (select jsonb_build_object('from', v_from, 'to', v_to, 'revenue', coalesce(sum("totalAmount"), 0), 'orders', count(*)) from in_range)
               || (select jsonb_build_object('profit', round(coalesce(sum(profit), 0)), 'noCostRevenue', coalesce(sum(subtotal) filter (where profit is null), 0)) from items)
               || (select jsonb_build_object('inventoryCost', -coalesce(sum(amount), 0),
                     'netProfit', (select coalesce(sum("totalAmount"), 0) from in_range) - coalesce(sum(amount), 0)) from purchases),
      'purchases', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'amount', amount, 'note', note, 'spentOn', "spentOn") order by "spentOn" desc, "createdAt" desc), '[]') from purchases),
      'itemsInStock', (select coalesce(sum(stock), 0) from public."Product"),
      'daily', (select jsonb_agg(jsonb_build_object('date', to_char(d, 'YYYY-MM-DD'),
                  'revenue', (select coalesce(sum("totalAmount"), 0) from in_range where ("acceptedAt" at time zone 'Asia/Kolkata')::date = d::date),
                  'orders', (select count(*) from in_range where ("acceptedAt" at time zone 'Asia/Kolkata')::date = d::date),
                  'profit', (select round(coalesce(sum(profit), 0)) from items where ("acceptedAt" at time zone 'Asia/Kolkata')::date = d::date)) order by d)
                from generate_series(v_from, v_to, interval '1 day') d),
      'bestSellers', (select coalesce(jsonb_agg(b order by (b ->> 'quantity')::int desc, (b ->> 'revenue')::int desc), '[]') from (
                  select jsonb_build_object('name', min(product_name), 'quantity', sum(quantity), 'revenue', sum(subtotal), 'profit', round(sum(profit))) b
                  from items group by "productId" order by sum(quantity) desc, sum(subtotal) desc limit 10) x),
      'byCategory', (select coalesce(jsonb_agg(jsonb_build_object('name', category_name, 'revenue', revenue) order by revenue desc), '[]')
                from (select category_name, sum(subtotal) revenue from items group by category_name) x)));
end $$;

-- ---------- Owner alerts: ntfy phone app + WhatsApp (CallMeBot), sent by the database through pg_net ----------
do $$ begin
  if not exists (select from pg_namespace where nspname = 'net') then create extension pg_net; end if;
end $$;

/** Queues a WhatsApp message to the owner. Never raises: a failed alert must not block an order. */
create function public.send_whatsapp(p_text text) returns boolean language plpgsql volatile security definer set search_path = public as $$
declare s public."StoreSettings";
begin
  select * into s from public."StoreSettings" where id = 1;
  if s."alertPhone" = '' or s."alertKey" = '' then return false; end if;
  perform net.http_get('https://api.callmebot.com/whatsapp.php',
    jsonb_build_object('phone', s."alertPhone", 'text', p_text, 'apikey', s."alertKey"));
  return true;
exception when others then
  return false;
end $$;

/** Push notification to the ntfy app on the owner's phone. Never raises. */
create function public.send_push(p_title text, p_text text) returns boolean language plpgsql volatile security definer set search_path = public as $$
declare s public."StoreSettings";
begin
  select * into s from public."StoreSettings" where id = 1;
  if s."pushTopic" = '' then return false; end if;
  perform net.http_post(url := 'https://ntfy.sh/', body := jsonb_build_object('topic', s."pushTopic", 'title', p_title, 'message', p_text,
    'priority', 5, 'tags', jsonb_build_array('shopping_cart'), 'click', 'https://gurlivsingh.github.io/hostel-snacks/admin/orders'));
  return true;
exception when others then
  return false;
end $$;

/** Every alert channel the owner turned on. True if at least one was used. */
create function public.notify_owner(p_title text, p_text text) returns boolean language plpgsql volatile security definer set search_path = public as $$
declare v_push boolean := public.send_push(p_title, p_text);
begin
  return public.send_whatsapp('*' || p_title || E'*\n' || p_text) or v_push;
end $$;

create function public.order_paid_alert() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.notify_owner(format('New paid order %s – ₹%s', new."orderNumber", new."totalAmount"),
    format(E'Name: %s (%s)\nPaid as: %s\nItems: %s', new."customerName", new."customerPhone", new."upiRef",
      (select string_agg(i.quantity || '× ' || i."productNameSnapshot", ', ' order by i."productNameSnapshot")
         from public."OrderItem" i where i."orderId" = new.id)));
  return null;
end $$;

create trigger order_paid_alert after update on public."Order" for each row
  when (old."orderStatus" = 'PENDING_PAYMENT' and new."orderStatus" = 'PLACED') execute function public.order_paid_alert();

create function public.admin_test_alert() returns void language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.require_admin();
  if not public.notify_owner('Test from Hostel Snacks', 'Notifications are working. You will get one for every paid order.') then
    raise exception 'Turn on phone notifications (or WhatsApp alerts) first.';
  end if;
end $$;

/** Turns phone notifications on with a fresh secret topic, or off. Returns the settings. */
create function public.admin_set_push(p_on boolean) returns jsonb language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.require_admin();
  update public."StoreSettings" set "pushTopic" = case when p_on then 'hostel-snacks-' || replace(gen_random_uuid()::text, '-', '') else '' end where id = 1;
  return public.admin_settings();
end $$;

-- ---------- Lock it down ----------
alter table public.admins enable row level security;
alter table public."Category" enable row level security;
alter table public."Product" enable row level security;
alter table public."ProductCost" enable row level security;
alter table public."Order" enable row level security;
alter table public."OrderItem" enable row level security;
alter table public."InventoryTransaction" enable row level security;
alter table public."InventoryPurchase" enable row level security;
alter table public."StoreSettings" enable row level security;

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke execute on all functions in schema public from public, anon, authenticated;

grant execute on function public.is_admin(), public.get_store(), public.create_order(text, text, jsonb),
  public.submit_payment(text, text, text), public.track_order(text, text) to anon, authenticated;
grant execute on function public.admin_me(), public.admin_dashboard(), public.admin_settings(), public.admin_save_settings(jsonb),
  public.admin_set_open(boolean), public.admin_categories(), public.admin_save_category(text, text, int), public.admin_delete_category(text),
  public.admin_products(), public.admin_save_product(text, jsonb), public.admin_delete_product(text), public.admin_adjust_stock(jsonb, text),
  public.admin_stock_history(text, text, int, int), public.admin_orders(text, date, date, text, int), public.admin_order(text),
  public.admin_confirm_payment(text), public.admin_set_status(text, text), public.admin_cancel_order(text, text), public.admin_remove_order(text, text),
  public.admin_analytics(date, date), public.admin_test_alert(), public.admin_record_sale(text, text, jsonb), public.admin_set_push(boolean),
  public.admin_add_purchase(numeric, text, date), public.admin_delete_purchase(text) to authenticated;

-- Live updates: the shop listens for product changes, the owner's admin page for order changes.
-- Supabase only sends a change to someone allowed to read that row, so these read rules are also what limits live updates.
grant select on public."Product" to anon, authenticated;
create policy "Products on sale are public" on public."Product" for select using ("isActive" or public.is_admin());
grant select on public."Order" to authenticated;
create policy "Only the owner sees orders" on public."Order" for select to authenticated using (public.is_admin());
alter publication supabase_realtime add table public."Product", public."Order";

-- Product photos: anyone can view, only the owner can upload.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-images', 'product-images', true, 2097152, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do nothing;
create policy "Owner uploads product photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'product-images' and public.is_admin());

-- ---------- Starting menu (from the owner's Notion stock table; MRPs from the rate list) ----------
with cats as (
  insert into public."Category" (name, "sortOrder")
  values ('Chips', 0), ('Noodles', 1), ('Soft Drinks', 2), ('Biscuits', 3), ('Chocolate', 4), ('Chewing Gum', 5)
  returning id, name
)
insert into public."Product" (name, price, stock, mrp, "categoryId", "isFeatured")
select v.name, v.price, v.stock, v.mrp, cats.id, v.name in ('Maggi', 'Red Bull', 'Kurkure Chilli Chataka', 'Dark Fantasy')
from (values
  ('Chips', 'Green Lays', 30, 9, 25), ('Chips', 'Blue Lays', 30, 4, 25), ('Chips', 'Sizzlin'' Hot Lays', 30, 0, 25),
  ('Chips', 'Kurkure', 30, 4, 20), ('Chips', 'Kurkure Chilli Chataka', 30, 5, 20), ('Chips', 'Kurkure Solid Masti', 30, 3, 20),
  ('Chips', 'Tedhe Medhe', 25, 8, 20), ('Chips', 'Protein Chips', 45, 1, 40), ('Chips', 'Bikaji Bhel Puri', 80, 0, 50),
  ('Noodles', 'Maggi', 20, 7, 15), ('Noodles', 'Maggi Masala', 10, 3, 5), ('Noodles', 'Wai Wai Cup Noodles Veg', 80, 5, 55),
  ('Noodles', 'Wai Wai Cup Noodles Non Veg', 80, 3, 55),
  ('Soft Drinks', 'Red Bull', 150, 3, 125), ('Soft Drinks', 'Hell', 90, 5, 60), ('Soft Drinks', 'Coke Zero 750ml', 55, 2, 40),
  ('Soft Drinks', 'Coke Zero 250ml', 25, 0, 10), ('Soft Drinks', 'Diet Coke 200ml', 50, 0, 30),
  ('Biscuits', 'Oreo', 20, 1, 10), ('Biscuits', 'Dark Fantasy', 10, 0, 5), ('Biscuits', 'Hide and Seek', 35, 0, 30), ('Biscuits', 'Bourbon', 40, 0, 35),
  ('Chocolate', 'Munch', 25, 4, 20),
  ('Chewing Gum', 'Happydent', 20, 10, 10)
) v (category, name, price, stock, mrp)
join cats on cats.name = v.category;

insert into public."InventoryTransaction" ("productId", "transactionType", quantity, "previousStock", "newStock", note)
select id, 'ADJUSTMENT', stock, 0, stock, 'Opening stock (from Notion)' from public."Product" where stock > 0;

commit;

-- ---------- Last step: make your login the owner ----------
-- 1. Authentication → Users → Add user → Create new user: your email + a strong password, tick "Auto Confirm User".
-- 2. Run this line with your email:
--    insert into public.admins (user_id) select id from auth.users where email = 'you@example.com';
-- 3. Authentication → Sign In / Providers → turn OFF "Allow new users to sign up".
