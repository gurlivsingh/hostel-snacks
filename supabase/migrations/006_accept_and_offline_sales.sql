-- Run once in the Supabase SQL Editor after 005_numeric_order_numbers.sql.
-- Orders count in sales only once the owner accepts them; the owner can record offline sales.
begin;
alter table public."Order" add column "acceptedAt" timestamptz,
  add column source text not null default 'ONLINE' check (source in ('ONLINE', 'OFFLINE'));
create index on public."Order" ("acceptedAt");
-- orders the owner already moved on count as accepted then
update public."Order" set "acceptedAt" = coalesce("preparingAt", "readyAt", "completedAt") where "orderStatus" in ('PREPARING', 'READY', 'COMPLETED');
create or replace function public.admin_set_status(p_id text, p_status text) returns void language plpgsql volatile security definer set search_path = public as $$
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
create or replace function public.admin_dashboard() returns jsonb language plpgsql stable security definer set search_path = public as $$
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
    ), items as (
      select i.*, p.name as product_name, c.name as category_name
      from public."OrderItem" i join in_range o on o.id = i."orderId"
      join public."Product" p on p.id = i."productId" join public."Category" c on c.id = p."categoryId"
    )
    select jsonb_build_object(
      'today', (select jsonb_build_object('revenue', coalesce(sum("totalAmount"), 0), 'orders', count(*)) from paid where "acceptedAt" >= public.ist_start(v_today)),
      'week', (select jsonb_build_object('revenue', coalesce(sum("totalAmount"), 0), 'orders', count(*)) from paid where "acceptedAt" >= public.ist_start(v_today - 6)),
      'month', (select jsonb_build_object('revenue', coalesce(sum("totalAmount"), 0), 'orders', count(*)) from paid where "acceptedAt" >= public.ist_start(date_trunc('month', v_today)::date)),
      'allTimeOrders', (select count(*) from paid),
      'range', (select jsonb_build_object('from', v_from, 'to', v_to, 'revenue', coalesce(sum("totalAmount"), 0), 'orders', count(*)) from in_range),
      'daily', (select jsonb_agg(jsonb_build_object('date', to_char(d, 'YYYY-MM-DD'),
                  'revenue', (select coalesce(sum("totalAmount"), 0) from in_range where ("acceptedAt" at time zone 'Asia/Kolkata')::date = d::date),
                  'orders', (select count(*) from in_range where ("acceptedAt" at time zone 'Asia/Kolkata')::date = d::date)) order by d)
                from generate_series(v_from, v_to, interval '1 day') d),
      'bestSellers', (select coalesce(jsonb_agg(b order by (b ->> 'quantity')::int desc, (b ->> 'revenue')::int desc), '[]') from (
                  select jsonb_build_object('name', min(product_name), 'quantity', sum(quantity), 'revenue', sum(subtotal)) b
                  from items group by "productId" order by sum(quantity) desc, sum(subtotal) desc limit 10) x),
      'byCategory', (select coalesce(jsonb_agg(jsonb_build_object('name', category_name, 'revenue', revenue) order by revenue desc), '[]')
                from (select category_name, sum(subtotal) revenue from items group by category_name) x)));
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
     or exists (select 1 from public.cart_lines(p_items) l left join public."Product" p on p.id = l.pid where p.id is null) then
    raise exception 'One of the items cannot be recorded. Please refresh the page and try again.';
  end if;

  insert into public."Order" ("orderNumber", "customerName", "customerPhone", "totalAmount", "orderStatus", source, "paidAt", "acceptedAt", "completedAt")
  values (lpad(nextval('public.order_number_seq')::text, 3, '0'), v_name, v_phone,
          (select sum(p.price * l.qty) from public.cart_lines(p_items) l join public."Product" p on p.id = l.pid), 'COMPLETED', 'OFFLINE', now(), now(), now())
  returning * into o;
  insert into public."OrderItem" ("orderId", "productId", "productNameSnapshot", "unitPriceSnapshot", quantity, subtotal)
  select o.id, p.id, p.name, p.price, l.qty, p.price * l.qty from public.cart_lines(p_items) l join public."Product" p on p.id = l.pid;
  return public.admin_order_json(o);
end $$;
revoke execute on function public.admin_record_sale(text, text, jsonb) from public, anon, authenticated;
grant execute on function public.admin_record_sale(text, text, jsonb) to authenticated;
commit;
