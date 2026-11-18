// Shopify Admin GraphQL client for the stock helper.
// Auth: SHOPIFY_ACCESS_TOKEN if set, otherwise the Dev Dashboard app's client id + secret
// (client-credentials grant; the token lasts 24 hours and is refreshed automatically).

export const API_VERSION = '2026-10';

export class ShopifyError extends Error {
  /** definitive = Shopify answered and changed nothing; otherwise the outcome is unknown (retry with the same key). */
  constructor(message, { definitive = false, code = null } = {}) {
    super(message);
    this.definitive = definitive;
    this.code = code;
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export function client(env, fetchImpl = fetch, { pause = wait } = {}) {
  let cached = null;
  // SHOPIFY_BASE_URL is only for local testing against a fake Shopify; normally it is https://<SHOP>.
  const base = () => env.SHOPIFY_BASE_URL || `https://${env.SHOP}`;

  async function token() {
    if (env.SHOPIFY_ACCESS_TOKEN) return env.SHOPIFY_ACCESS_TOKEN;
    if (cached && cached.exp > Date.now() + 60_000) return cached.token;
    let res;
    try {
      res = await fetchImpl(`${base()}/admin/oauth/access_token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'client_credentials', client_id: env.SHOPIFY_CLIENT_ID, client_secret: env.SHOPIFY_CLIENT_SECRET }).toString(),
      });
    } catch (e) {
      throw new ShopifyError(`Could not reach Shopify (${e.message})`);
    }
    // Nothing was changed in the store, but retrying cannot help until the settings are fixed.
    if (!res.ok) throw new ShopifyError(`Shopify sign-in failed (${res.status}). Check the app's client id and secret.`, { definitive: true, code: 'AUTH' });
    const j = await res.json();
    cached = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
    return j.access_token;
  }

  /** Send an exact request body (string). Returns the parsed reply; throws ShopifyError on transport problems. */
  async function raw(body) {
    const t = await token();
    for (let attempt = 0; attempt < 4; attempt++) {
      let res;
      try {
        res = await fetchImpl(`${base()}/admin/api/${API_VERSION}/graphql.json`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': t },
          body,
        });
      } catch (e) {
        throw new ShopifyError(`Could not reach Shopify (${e.message})`);
      }
      if (res.status === 429) { await pause(1500 * (attempt + 1)); continue; }
      if (res.status === 401 || res.status === 403) {
        cached = null;
        throw new ShopifyError(`Shopify refused access (${res.status}). Check the app's permissions.`, { definitive: true, code: 'AUTH' });
      }
      if (!res.ok) throw new ShopifyError(`Shopify error ${res.status}`);
      const j = await res.json();
      if (j.errors?.some?.((e) => e.extensions?.code === 'THROTTLED')) { await pause(2000); continue; }
      return j;
    }
    throw new ShopifyError('Shopify is rate limiting. Will try again.');
  }

  async function gql(query, variables = {}) {
    const j = await raw(JSON.stringify({ query, variables }));
    if (j.errors?.length) throw new ShopifyError(`Shopify: ${j.errors.map((e) => e.message).join('; ')}`, { definitive: true, code: j.errors[0]?.extensions?.code || null });
    return j.data;
  }

  return { token, raw, gql };
}

export const ORDER_QUERY = `query PackOrder($id: ID!) {
  order(id: $id) {
    id name createdAt cancelledAt test tags
    lineItems(first: 100) { nodes { id name quantity currentQuantity customAttributes { key value } } }
    refunds(first: 50) { id refundLineItems(first: 100) { nodes { quantity restockType restocked lineItem { id } } } }
  }
}`;

export const CATALOG_QUERY = `query PackCatalog($cursor: String) {
  products(first: 50, after: $cursor) {
    pageInfo { hasNextPage endCursor }
    nodes { title variants(first: 100) { nodes { id title inventoryItem { id tracked } } } }
  }
}`;

export const SWEEP_QUERY = `query PackSweep($q: String, $cursor: String) {
  orders(first: 100, after: $cursor, query: $q) {
    pageInfo { hasNextPage endCursor }
    nodes { id }
  }
}`;

export const TAG_MUTATION = `mutation PackTag($id: ID!, $tags: [String!]!) {
  tagsAdd(id: $id, tags: $tags) { userErrors { message } }
}`;

export const HOOKS_QUERY = `query PackHooks { webhookSubscriptions(first: 50) { nodes { id topic uri } } }`;
export const HOOK_CREATE = `mutation PackHook($topic: WebhookSubscriptionTopic!, $uri: String!) {
  webhookSubscriptionCreate(topic: $topic, webhookSubscription: { uri: $uri, format: JSON }) {
    webhookSubscription { id topic uri }
    userErrors { field message }
  }
}`;
export const LOCATIONS_QUERY = `query PackLocations { locations(first: 20) { nodes { id name isActive } } }`;

export const ADJUST_MUTATION = `mutation AdjustPackStock($input: InventoryAdjustQuantitiesInput!, $key: String!) {
  inventoryAdjustQuantities(input: $input) @idempotent(key: $key) {
    inventoryAdjustmentGroup { id }
    userErrors { field message }
  }
}`;

/** The exact text sent. It is stored before sending, so a retry is byte-for-byte the same request. */
export const adjustBody = (input, key) => JSON.stringify({ query: ADJUST_MUTATION, variables: { input, key } });

// Errors where Shopify may still be working on (or may already have applied) the change.
const UNSURE = new Set(['IDEMPOTENCY_CONCURRENT_REQUEST', 'INTERNAL_SERVER_ERROR', 'TIMEOUT']);

export async function sendAdjust(sh, body) {
  const j = await sh.raw(body);
  if (j.errors?.length) {
    const code = j.errors[0]?.extensions?.code || null;
    throw new ShopifyError(`Shopify: ${j.errors.map((e) => e.message).join('; ')}`, { definitive: !UNSURE.has(code), code });
  }
  const r = j.data?.inventoryAdjustQuantities;
  if (!r) throw new ShopifyError('Shopify gave no answer');
  if (r.userErrors?.length) throw new ShopifyError(r.userErrors.map((e) => e.message).join('; '), { definitive: true, code: 'USER_ERROR' });
  return r.inventoryAdjustmentGroup;
}

export async function loadCatalog(sh) {
  const products = [];
  let cursor = null;
  for (let page = 0; page < 20; page++) {
    const d = await sh.gql(CATALOG_QUERY, { cursor });
    products.push(...d.products.nodes);
    if (!d.products.pageInfo.hasNextPage) break;
    cursor = d.products.pageInfo.endCursor;
  }
  return products;
}
