-- Run once in the Supabase SQL Editor on a database made from the earlier schema.sql.
-- Payment step: customers send the name on their UPI account instead of the 12-digit reference,
-- and see the pickup room as soon as they do.
begin;
alter table public."Order" drop constraint "Order_upiRef_key", drop constraint "Order_upiRef_check";
alter table public."Order" add constraint "Order_upiRef_check" check (length("upiRef") <= 60);
/** What a customer may see about their own order. Pickup room once they say they've paid (they show the screenshot there). */
create or replace function public.public_order(o public."Order") returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'orderNumber', o."orderNumber", 'customerName', o."customerName", 'totalAmount', o."totalAmount",
    'orderStatus', o."orderStatus", 'upiRef', o."upiRef", 'createdAt', o."createdAt",
    'paymentSubmittedAt', o."paymentSubmittedAt", 'paidAt', o."paidAt", 'preparingAt', o."preparingAt",
    'readyAt', o."readyAt", 'completedAt', o."completedAt", 'cancelledAt', o."cancelledAt", 'cancelReason', o."cancelReason",
    'items', (select coalesce(jsonb_agg(jsonb_build_object('name', i."productNameSnapshot", 'unitPrice', i."unitPriceSnapshot",
                'quantity', i.quantity, 'subtotal', i.subtotal) order by i."productNameSnapshot"), '[]')
              from public."OrderItem" i where i."orderId" = o.id),
    'payTo', case when o."orderStatus" = 'PENDING_PAYMENT'
      then jsonb_build_object('upiId', s."upiId", 'upiName', coalesce(nullif(s."upiName", ''), s."storeName")) end,
    'pickup', case when o."upiRef" is not null and o."orderStatus" <> 'CANCELLED'
      then jsonb_build_object('storeName', s."storeName", 'hostelName', s."hostelName", 'roomNumber', s."roomNumber",
        'instructions', s."pickupInstructions", 'contactNumber', s."contactNumber") end)
  from public."StoreSettings" s where s.id = 1
$$;
/** "I've paid": the customer sends the name on their UPI account so the owner can spot the payment in their UPI app. */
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
  update public."Order" set "upiRef" = v_name, "paymentSubmittedAt" = now()
  where id = o.id and "orderStatus" = 'PENDING_PAYMENT' returning * into o;
  if not found then raise exception 'This order is no longer waiting for payment.'; end if;
  return public.public_order(o);
end $$;
commit;
