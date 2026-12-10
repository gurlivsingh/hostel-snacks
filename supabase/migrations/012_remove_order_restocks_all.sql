-- Run once in the Supabase SQL Editor after 011_remove_order.sql.
-- Removing a completed order now always puts all its items back in stock.
begin;
create or replace function public.admin_remove_order(p_id text, p_reason text) returns jsonb
language plpgsql volatile security definer set search_path = public as $$
declare
  o public."Order";
  v_reason text := coalesce(nullif(trim(coalesce(p_reason, '')), ''), 'Removed: recorded by mistake');
  v_back jsonb;
  v_items int;
begin
  perform public.require_admin();
  if length(v_reason) > 200 then raise exception 'Reason is too long (max 200 characters)'; end if;
  select * into o from public."Order" where id = p_id for update;
  if not found or o."orderStatus" <> 'COMPLETED' then raise exception 'Only completed orders can be removed. Refresh and try again.'; end if;
  select jsonb_agg(jsonb_build_object('productId', "productId", 'type', 'ADJUSTMENT', 'delta', qty)), coalesce(sum(qty), 0)
    into v_back, v_items
  from (select "productId", sum(quantity)::int qty from public."OrderItem" where "orderId" = o.id group by "productId") t;
  if v_back is not null then perform public.apply_stock_changes(v_back, 'Removed order ' || o."orderNumber"); end if;
  update public."Order" set "orderStatus" = 'CANCELLED', "cancelledAt" = now(), "cancelReason" = v_reason where id = p_id;
  return jsonb_build_object('itemsBack', v_items);
end $$;
commit;
