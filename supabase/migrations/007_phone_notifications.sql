-- Run once in the Supabase SQL Editor after 006_accept_and_offline_sales.sql.
-- Phone notifications through the free ntfy app, next to WhatsApp.
begin;
alter table public."StoreSettings" add column "pushTopic" text not null default '';
create or replace function public.send_push(p_title text, p_text text) returns boolean language plpgsql volatile security definer set search_path = public as $$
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
create or replace function public.notify_owner(p_title text, p_text text) returns boolean language plpgsql volatile security definer set search_path = public as $$
declare v_push boolean := public.send_push(p_title, p_text);
begin
  return public.send_whatsapp('*' || p_title || E'*\n' || p_text) or v_push;
end $$;
create or replace function public.order_paid_alert() returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.notify_owner(format('New paid order %s – ₹%s', new."orderNumber", new."totalAmount"),
    format(E'Name: %s (%s)\nPaid as: %s\nItems: %s', new."customerName", new."customerPhone", new."upiRef",
      (select string_agg(i.quantity || '× ' || i."productNameSnapshot", ', ' order by i."productNameSnapshot")
         from public."OrderItem" i where i."orderId" = new.id)));
  return null;
end $$;
create or replace function public.admin_test_alert() returns void language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.require_admin();
  if not public.notify_owner('Test from Hostel Snacks', 'Notifications are working. You will get one for every paid order.') then
    raise exception 'Turn on phone notifications (or WhatsApp alerts) first.';
  end if;
end $$;
create or replace function public.admin_set_push(p_on boolean) returns jsonb language plpgsql volatile security definer set search_path = public as $$
begin
  perform public.require_admin();
  update public."StoreSettings" set "pushTopic" = case when p_on then 'hostel-snacks-' || replace(gen_random_uuid()::text, '-', '') else '' end where id = 1;
  return public.admin_settings();
end $$;
revoke execute on function public.send_push(text, text), public.notify_owner(text, text), public.admin_set_push(boolean) from public, anon, authenticated;
grant execute on function public.admin_set_push(boolean) to authenticated;
commit;
