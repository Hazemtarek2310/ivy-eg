# Instagram feed setup

The home page strip reads `/api/instagram`, a Vercel serverless function (`api/instagram.js`).
The access token lives only in Vercel environment variables and is never sent to the browser.
Responses are cached at Vercel's CDN for an hour, so Instagram is called about once an hour.

## 1. Meta app and token

1. The Instagram account must be a **Business or Creator** account.
2. At developers.facebook.com create an app (type **Business**), then add the product
   **Instagram** > **API setup with Instagram login**.
3. Under **Instagram > API setup**, add the `@ivywear.eg` account (**Add account**) and sign in
   to authorize it. Needed permission: `instagram_business_basic`.
4. Click **Generate token** for that account. This is a short-lived token.
5. Exchange it for a long-lived token (about 60 days). Run this once in a terminal:

   ```bash
   curl -s "https://graph.instagram.com/access_token?grant_type=ig_exchange_token&client_secret=APP_SECRET&access_token=SHORT_LIVED_TOKEN"
   ```

   `APP_SECRET` is in the app's **Settings > Basic**. The response holds `access_token` and
   `expires_in` (seconds).
6. While the app is in development mode, only accounts with a role on the app (admin, developer,
   tester) can use it. That is fine for reading your own account's feed. Public App Review is not
   needed for this.

## 2. Vercel environment variables

Project > Settings > Environment Variables (Production, and Preview if you want it there):

| Name | Value |
|------|-------|
| `INSTAGRAM_ACCESS_TOKEN` | the long-lived token from step 1.5 |
| `CRON_SECRET` | any long random string (for example `openssl rand -hex 32`) |

Redeploy after adding them.

## 3. Check it

- Open `https://YOUR-DOMAIN/api/instagram`. You should see `{"data":[...]}` with up to 6 posts.
- The home page strip then shows them, each tile linking to its post.
- If the function errors or the token is missing, the strip falls back to the local photos in
  `public/IMGs/instagram/1.jpg` to `6.jpg`.

## Keeping the token alive

A long-lived token expires after 60 days. `vercel.json` schedules `/api/instagram-refresh` on the
1st of every month; it refreshes the token with Instagram, which restarts its 60 days. The
function reports `rotated: true` and logs a line if Instagram ever returns a different token
string; if that happens, copy the new token into `INSTAGRAM_ACCESS_TOKEN` by hand. If the token
does expire, repeat steps 1.4 and 1.5 and update the variable.

Cron jobs need a Vercel plan that includes them; on the free plan, set a calendar reminder to
run the refresh yourself:

```bash
curl -s "https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=YOUR_TOKEN"
```

## Local development

Vite does not run `/api` functions, so locally the strip shows the local fallback photos. To test
the function itself, run `npx vercel dev` with the two variables in a `.env.local` file.
