-- Run once in the Supabase SQL Editor after 010_offline_sales_reduce_stock.sql.
-- Remove a completed order recorded by mistake: it leaves sales and its items go back into stock.
begin;
create function public.admin_remove_order(p_id text, p_reason text) returns jsonb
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
  -- shortcut: the sale's stock rows are found by their note ('Offline sale 057'); add an orderId column if notes ever get edited.
  select jsonb_agg(jsonb_build_object('productId', "productId", 'type', 'ADJUSTMENT', 'delta', -taken)), coalesce(-sum(taken), 0)
    into v_back, v_items
  from (select "productId", sum(quantity) taken from public."InventoryTransaction"
        where note = 'Offline sale ' || o."orderNumber" group by "productId" having sum(quantity) < 0) t;
  if v_back is not null then perform public.apply_stock_changes(v_back, 'Removed order ' || o."orderNumber"); end if;
  update public."Order" set "orderStatus" = 'CANCELLED', "cancelledAt" = now(), "cancelReason" = v_reason where id = p_id;
  return jsonb_build_object('itemsBack', v_items);
end $$;
revoke execute on function public.admin_remove_order(text, text) from public, anon, authenticated;
grant execute on function public.admin_remove_order(text, text) to authenticated;
commit;
