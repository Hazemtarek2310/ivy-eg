# IVY Shopify theme

Upload: `cd theme && zip -r ../ivy-theme.zip .` then Online Store > Themes > Add theme > Upload zip, or `shopify theme push`.

## Store setup (admin)
- Products and collections: create collections "Latest drop" (home) and "All" (the shop page, title "The collection" via its collection title).
- Home (Customize): Hero photo + button links, Latest drop collection, Instagram strip photos (or add an Instagram app block, e.g. Behold, for a live feed).
- Navigation: main-menu = Shop, Size guide, Contact. Footer uses built-in columns; add "Link column" blocks to override.
- Pages (Online Store > Pages > Add page; pick the template on the right):
  - FAQs (handle faqs, template page.faq), Contact (handle contact, template page.contact)
  - Size guide (handle size-guide, template page.size-guide)
  - Make a return (handle make-a-return, template page.returns)
  - Track your order (handle track-your-order, template page.track)
- Policies (Settings > Policies): Refund, Privacy, Shipping, Terms. The footer links to them automatically.
- Checkout, payments, shipping rates, COD and order emails: all managed in Shopify settings.
- Newsletter sign-ups appear in Customers with tag "newsletter".
- Policy text to paste into Settings > Policies: see src/pages/legalContent.js in the React project (privacy, shipping, terms, refund).
