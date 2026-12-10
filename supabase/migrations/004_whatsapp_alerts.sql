-- Run once in the Supabase SQL Editor after 003_no_confirm_step.sql.
-- WhatsApp alert to the owner (CallMeBot) whenever a customer presses "I've paid".
begin;
alter table public."StoreSettings" add column "alertPhone" text not null default '', add column "alertKey" text not null default '';
create or replace function public.admin_settings() returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  perform public.require_admin();
  return (select to_jsonb(s) - 'alertKey' || jsonb_build_object('alertKeySet', s."alertKey" <> '') from public."StoreSettings" s where id = 1);
end $$;

create or replace function public.admin_save_settings(p jsonb) returns jsonb language plpgsql volatile security definer set search_path = public as $$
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

-- ---------- WhatsApp alerts (CallMeBot, sent by the database through pg_net) ----------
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

create function public.order_paid_alert() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.send_whatsapp(format(E'*New paid order %s – ₹%s*\nName: %s (%s)\nPaid as: %s\nItems: %s',
    new."orderNumber", new."totalAmount", new."customerName", new."customerPhone", new."upiRef",
    (select string_agg(i.quantity || '× ' || i."productNameSnapshot", ', ' order by i."productNameSnapshot")
       from public."OrderItem" i where i."orderId" = new.id)));
  return null;
end $$;

create trigger order_paid_alert after update on public."Order" for each row
  when (old."orderStatus" = 'PENDING_PAYMENT' and new."orderStatus" = 'PLACED') execute function public.order_paid_alert();

create function public.admin_test_alert() returns void language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.require_admin();
  if not public.send_whatsapp('Test from your Hostel Snacks admin: WhatsApp alerts are working.') then
    raise exception 'Save your WhatsApp number and CallMeBot key first.';
  end if;
end $$;

revoke execute on function public.send_whatsapp(text), public.order_paid_alert(), public.admin_test_alert() from public, anon, authenticated;
grant execute on function public.admin_test_alert() to authenticated;
commit;
