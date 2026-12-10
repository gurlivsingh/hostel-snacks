-- Run once in the Supabase SQL Editor after 007_phone_notifications.sql.
-- Cost prices (owner only), custom prices on offline sales, profit in analytics.
begin;
create table public."ProductCost" (
  "productId" text primary key references public."Product" (id) on delete cascade,
  cost numeric(10,2) not null check (cost between 0 and 100000)
);
alter table public."ProductCost" enable row level security;
revoke all on public."ProductCost" from anon, authenticated;
alter table public."OrderItem" add column "unitCostSnapshot" numeric(10,2);
create or replace function public.create_order(p_name text, p_phone text, p_items jsonb) returns jsonb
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

create or replace function public.admin_products() returns jsonb language plpgsql stable security definer set search_path = public as $$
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

create or replace function public.admin_save_product(p_id text, p jsonb) returns jsonb language plpgsql volatile security definer set search_path = public as $$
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

create or replace function public.admin_record_sale(p_name text, p_phone text, p_items jsonb) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  o public."Order";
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
  return public.admin_order_json(o);
end $$;

create or replace function public.admin_analytics(p_from date default null, p_to date default null) returns jsonb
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
    )
    select jsonb_build_object(
      'today', (select jsonb_build_object('revenue', coalesce(sum("totalAmount"), 0), 'orders', count(*)) from paid where "acceptedAt" >= public.ist_start(v_today)),
      'week', (select jsonb_build_object('revenue', coalesce(sum("totalAmount"), 0), 'orders', count(*)) from paid where "acceptedAt" >= public.ist_start(v_today - 6)),
      'month', (select jsonb_build_object('revenue', coalesce(sum("totalAmount"), 0), 'orders', count(*)) from paid where "acceptedAt" >= public.ist_start(date_trunc('month', v_today)::date)),
      'allTimeOrders', (select count(*) from paid),
      'range', (select jsonb_build_object('from', v_from, 'to', v_to, 'revenue', coalesce(sum("totalAmount"), 0), 'orders', count(*)) from in_range)
               || (select jsonb_build_object('profit', round(coalesce(sum(profit), 0)), 'noCostRevenue', coalesce(sum(subtotal) filter (where profit is null), 0)) from items),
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
commit;
