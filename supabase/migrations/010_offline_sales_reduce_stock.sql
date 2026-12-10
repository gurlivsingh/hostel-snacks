-- Run once in the Supabase SQL Editor after 009_inventory_spending.sql.
-- Offline sales now take the items out of stock (and are refused if there are not enough).
begin;
create or replace function public.admin_record_sale(p_name text, p_phone text, p_items jsonb) returns jsonb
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
  -- Offline sales take the items out of stock straight away (website orders don't: the owner counts those by hand).
  perform public.apply_stock_changes((select jsonb_agg(jsonb_build_object('productId', e ->> 'productId', 'type', 'ADJUSTMENT', 'delta', -(e ->> 'quantity')::int))
    from jsonb_array_elements(p_items) e), 'Offline sale ' || o."orderNumber");
  return public.admin_order_json(o);
end $$;
commit;
