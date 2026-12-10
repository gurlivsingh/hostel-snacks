-- Run once in the Supabase SQL Editor after 008_costs_and_profit.sql.
-- Money spent on stock, shown in Analytics as inventory cost (negative) and net profit; items in stock.
begin;
create table public."InventoryPurchase" (
  id text primary key default gen_random_uuid()::text,
  amount numeric(10,2) not null check (amount > 0 and amount <= 1000000),
  note text not null default '' check (length(note) <= 200),
  "spentOn" date not null,
  "createdAt" timestamptz not null default now()
);
create index on public."InventoryPurchase" ("spentOn");
alter table public."InventoryPurchase" enable row level security;
revoke all on public."InventoryPurchase" from anon, authenticated;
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
revoke execute on function public.admin_add_purchase(numeric, text, date), public.admin_delete_purchase(text) from public, anon, authenticated;
grant execute on function public.admin_add_purchase(numeric, text, date), public.admin_delete_purchase(text) to authenticated;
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
commit;
