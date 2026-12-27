# Farm CRM v2.11.9

## Changes
- Automatically marks a **Confirmed** order as **Order Complete** when its linked invoice has a delivery record with status **Delivered**.
- Excludes **Cancelled** orders from the Orders navigation active-count badge. Completed orders remain excluded as before.
- Reworked the Edit Order dialog to fit within the available viewport, scroll its form content independently, keep the save/cancel controls visible, and use a wider responsive layout so fields are not compressed or clipped.

## Delivery reconciliation rule
Order-to-delivery matching is performed through the relationship:
`Order.order_id` -> `Invoice.order_id` -> `Delivery.invoice_id`.

Only delivery status `Delivered` triggers automatic completion. Pending, Out for Delivery, Failed, and Rescheduled deliveries do not.


## v2.11.9 — Payment Notification Center and branding cleanup

- Moved payment review into CRM → Sales as Payment Notification Center.
- Split device registration and management into an Admin/Super Admin-only page.
- Enforced role permissions for viewing and reviewing payment notifications.
- Removed visible product-name references from the CRM and companion app.
