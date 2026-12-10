-- Run once in the Supabase SQL Editor after 004_whatsapp_alerts.sql.
-- Order numbers become 001, 002, … instead of SN + 6 letters.
begin;
create sequence public.order_number_seq;
revoke all on sequence public.order_number_seq from anon, authenticated;
/** "7", "007" or "#007" -> "007". */
create or replace function public.clean_order_number(p text) returns text language plpgsql immutable as $$
declare v text := ltrim(trim(coalesce(p, '')), '#');
begin
  if v !~ '^[0-9]{1,9}$' then raise exception 'Enter a valid order number (like 007)'; end if;
  return lpad(v::int::text, 3, '0');
end $$;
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

  insert into public."OrderItem" ("orderId", "productId", "productNameSnapshot", "unitPriceSnapshot", quantity, subtotal)
  select o.id, p.id, p.name, p.price, l.qty, p.price * l.qty from public.cart_lines(p_items) l join public."Product" p on p.id = l.pid;

  return jsonb_build_object('order', public.public_order(o), 'phone', v_phone);
end $$;
commit;
