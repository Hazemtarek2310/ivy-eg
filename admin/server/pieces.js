// Loads order lines and opens packs into real pieces (see expandPieces in analytics.js).
import { db } from './db.js';
import { expandPieces } from './analytics.js';
import { sqlSale, sqlValid } from './purpose.js';

export async function catalog() {
  const [products, variants, components, aliases] = await Promise.all([
    db.rows('select id, title, product_type, status, image from products'),
    db.rows('select id, product_id, title, inventory, inventory_item_id, shopify_cost from variants'),
    db.rows('select * from pack_components'),
    db.rows('select text, variant_id from piece_aliases'),
  ]);
  return { products, variants, components, aliases: new Map(aliases.map((a) => [a.text, a.variant_id])) };
}

/**
 * Pieces in a date range. purpose 'valid' (default): every real order, gifts included, for stock and restock.
 * purpose 'sale': normal sales only, for sales analysis.
 */
export async function piecesBetween(from, to, { purpose = 'valid' } = {}) {
  const where = purpose === 'sale' ? sqlSale('o') : sqlValid('o');
  const items = await db.rows(`select i.* from order_items i join orders o on o.id = i.order_id where o.local_date between $1 and $2 and ${where}`, [from, to]);
  return expandPieces({ items, ...(await catalog()) });
}
