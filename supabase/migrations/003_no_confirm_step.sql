-- Run once in the Supabase SQL Editor after 002_upi_name.sql.
-- No unpaid-orders limit per phone; "I've paid" places the order (no owner confirm step).
begin;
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
      values ('SN' || (select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + floor(random() * 32)::int, 1), '') from generate_series(1, 6)),
              v_name, v_phone, v_total)
      returning * into o;
      exit;
    exception when unique_violation then -- order number collision: pick another
      v_try := v_try + 1;
      if v_try >= 5 then raise; end if;
    end;
  end loop;

  insert into public."OrderItem" ("orderId", "productId", "productNameSnapshot", "unitPriceSnapshot", quantity, subtotal)
  select o.id, p.id, p.name, p.price, l.qty, p.price * l.qty from public.cart_lines(p_items) l join public."Product" p on p.id = l.pid;

  return jsonb_build_object('order', public.public_order(o), 'phone', v_phone);
end $$;
/** "I've paid": the customer sends the name on their UPI account and the order is placed straight away (owner's choice:
    no payment check on the site; they look at the customer's screenshot at pickup). */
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
  return public.public_order(o);
end $$;
commit;
