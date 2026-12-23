# WhatsApp confirmation (Meta Cloud API)

Working number: **+20 100 319 6335**.

The admin tool lives at **WhatsApp** in the menu (`#/messaging`). Connect credentials in **Settings → Integrations**.

Webhook URL (after this admin is published):

`https://admin.ivy-wear.com/api/whatsapp/webhook`

## Connect the number to Meta

1. Open [Meta Business Suite](https://business.facebook.com) with the IVY Business Manager.
2. **Accounts → WhatsApp accounts**. Create a WhatsApp Business Account if none exists, then add the phone **+20 100 319 6335**. Meta will ask you to verify it with an SMS or voice code on that SIM.
3. Open [developers.facebook.com/apps](https://developers.facebook.com/apps) and create an app (type **Business**) or reuse the IVY app. Add the **WhatsApp** product.
4. **WhatsApp → API setup**
   - Copy **Phone number ID** (this is not the digits of the number; it is Meta’s id).
   - Copy **WhatsApp Business Account ID** if shown.
5. Create a **system user** in Business settings, assign the WhatsApp account, and generate a **permanent token** with:
   - `whatsapp_business_messaging`
   - `whatsapp_business_management`
6. In the developer app: **WhatsApp → Configuration → Webhook**
   - Callback URL: `https://admin.ivy-wear.com/api/whatsapp/webhook`
   - Verify token: invent a long string (same value you paste in IVY Admin).
   - Subscribe to the field **messages**.
7. **App settings → Basic**: copy **App secret**.
8. In IVY Admin → Settings → Integrations → WhatsApp, paste phone number ID, token, verify token, and app secret. Display number stays `+20 100 319 6335`. Save. The admin will call Meta to check the phone id.
9. Send a test from **WhatsApp → To confirm** to a number that has messaged you in the last 24 hours, or that you can reach with a template later.

Until a customer messages you first (or you use an approved template), Meta only delivers session messages inside a 24-hour window. First-time confirmation to new buyers needs a **utility template** approved in WhatsApp Manager; the tree buttons work after that window is open.

## Shopify scopes for auto-fulfill

The connected Shopify app must include **write_fulfillments** and **read_merchant_managed_fulfillment_orders** (plus the existing order scopes). After adding them, reinstall or refresh the token.

## Courier API

When the customer taps **Confirm order**, the admin POSTs JSON to the courier HTTPS URL (Settings → Courier API), then fulfills the Shopify order.

Body fields: `order_id`, `order_name`, `customer_name`, `phone`, `governorate`, `city`, `total_egp`, `items`, `confirmed_at`.

If the courier URL is empty, Shopify fulfill still runs.

## Trees

- **Confirmation**: first message + two buttons (Confirm / Not this order). Confirm → courier + fulfill.
- **Marketing**: extra trees for offers. Same editor; Confirm is optional.

Placeholders in the text: `{{customer_name}}` `{{order_name}}` `{{total}}` `{{items}}` `{{governorate}}` `{{city}}` `{{phone}}`.
