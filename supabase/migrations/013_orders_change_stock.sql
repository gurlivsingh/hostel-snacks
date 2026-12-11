-- Run once in the Supabase SQL Editor after 012_remove_order_restocks_all.sql.
-- Website orders take their items out of stock when the customer presses "I've paid"; cancelling or removing
-- an order puts back exactly what that order took. Stock moves are now linked to their order.
begin;
alter table public."InventoryTransaction" add column "orderId" text references public."Order" (id) on delete set null;
create index on public."InventoryTransaction" ("orderId");
-- Link the offline-sale and removal rows written before this change to their orders.
update public."InventoryTransaction" t set "orderId" = o.id from public."Order" o
where t."orderId" is null and t.note in ('Offline sale ' || o."orderNumber", 'Removed order ' || o."orderNumber");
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
revoke execute on function public.move_order_stock(text, boolean, text) from public, anon, authenticated;
create or replace function public.submit_payment(p_order_number text, p_phone text, p_upi_ref text) returns jsonb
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
create or replace function public.admin_cancel_order(p_id text, p_reason text) returns void language plpgsql volatile security definer set search_path = public as $$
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
create or replace function public.admin_remove_order(p_id text, p_reason text) returns jsonb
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
  perform public.move_order_stock(o.id, true, 'Offline sale ' || o."orderNumber");
  return public.admin_order_json(o);
end $$;
commit;
