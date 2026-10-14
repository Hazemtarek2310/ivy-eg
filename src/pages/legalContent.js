// Policy copy for /privacy, /shipping and /terms. Reviewed for accuracy against how the store
// works today (cash on delivery, Telda/InstaPay, governorate delivery fee); have it checked
// by a lawyer before relying on it.
export const UPDATED = 'October 2026'

export const LEGAL_PAGES = {
  privacy: {
    title: 'Privacy policy',
    lead: 'What we collect when you shop or contact IVY, why we collect it and how you can ask us to remove it.',
    sections: [
      {
        heading: 'What we collect',
        body: [
          'When you place an order we collect your name, email, phone number, delivery address and the items you order.',
          'When you use the contact form we collect your name, email, phone number and message. If you join the newsletter we collect your email address.',
          'Your cart is saved in your own browser so it is still there when you come back. It is not sent to us until you check out.'
        ]
      },
      {
        heading: 'How we use it',
        body: [
          'We use your details to prepare, deliver and confirm your order, to answer your messages and, if you subscribed, to send you news about drops, restocks and sales.',
          'We do not sell your personal information.'
        ]
      },
      {
        heading: 'Who sees it',
        body: [
          'Our team sees order and contact details so we can fulfil and support your order. Your name, phone number and address are shared with the courier that delivers your parcel.',
          'We use third-party services to run the store, such as hosting and email delivery. They only process data on our behalf.'
        ]
      },
      {
        heading: 'Your choices',
        body: [
          'You can unsubscribe from marketing emails at any time by replying to one of them or contacting us.',
          'You can ask us to correct or delete the personal information we hold about you by contacting us with your name and the email or phone number you used.'
        ]
      },
      {
        heading: 'Changes to this policy',
        body: ['If we change how we handle personal information we will update this page and the date above.']
      }
    ]
  },
  shipping: {
    title: 'Shipping policy',
    lead: 'How delivery and payment work for IVY orders.',
    sections: [
      {
        heading: 'Where we deliver',
        body: ['We deliver across Egypt. Choose your governorate at checkout to see your delivery fee before you place the order.']
      },
      {
        heading: 'Delivery fee',
        body: ['The delivery fee depends on your governorate and is added to your total at checkout. Promo codes, when valid, are applied before you confirm.']
      },
      {
        heading: 'Payment',
        body: [
          'Cash on delivery is available: you pay the courier when your order arrives.',
          'You can also pay by Telda or InstaPay. The payment details are shown at checkout, and we confirm your order once the payment arrives.'
        ]
      },
      {
        heading: 'After you order',
        body: [
          'We confirm your order by phone or email using the details you gave at checkout. Please make sure your phone number and address are correct, because the courier will use them.',
          'You can ask for an update on your order any time with your order number and phone number.'
        ]
      },
      {
        heading: 'Problems with a delivery',
        body: ['If your parcel arrives damaged, or with a different size or color than you ordered, read our returns and exchanges policy and contact us as soon as you receive it.']
      }
    ]
  },
  terms: {
    title: 'Terms & conditions',
    lead: 'The terms that apply when you use this website and buy from IVY.',
    sections: [
      {
        heading: 'Using the site',
        body: ['By using this website or placing an order you agree to these terms. If you do not agree, please do not use the site.']
      },
      {
        heading: 'Products and prices',
        body: [
          'We do our best to show colors and sizes accurately, but screens differ slightly. Check the size guide before you order.',
          'Prices are in Egyptian pounds (EGP). We may change prices or remove a product at any time, but the price you saw when you placed your order is the price you pay.'
        ]
      },
      {
        heading: 'Orders',
        body: [
          'Placing an order is an offer to buy. We accept it when we confirm it with you. We may cancel an order, for example if an item is out of stock or the details cannot be verified, and we will tell you if we do.'
        ]
      },
      {
        heading: 'Returns and exchanges',
        body: ['IVY makes underwear. For hygiene reasons, items cannot be returned or exchanged once delivered, except for a manufacturing defect or if we sent a different size or color than you ordered. The full rules are in our returns and exchanges policy.']
      },
      {
        heading: 'Promo codes',
        body: ['Promo codes are valid for the period and conditions shown with the code. Each code can only be used as described and cannot be exchanged for cash.']
      },
      {
        heading: 'Intellectual property',
        body: ['The IVY name, logo, photos and designs belong to IVY. Please do not copy or reuse them without our written permission.']
      },
      {
        heading: 'Contact',
        body: ['Questions about these terms? Reach us through the contact page.']
      }
    ]
  }
}

export const FAQS = [
  {
    q: 'How do I find my size?',
    a: 'IVY sizes go by your waist. Measure once, then match it to the chart on the size guide page. We recommend checking before you order, because underwear cannot be exchanged for a different size after delivery.',
    link: { to: '/size-guide', label: 'Open the size guide' }
  },
  {
    q: 'How can I pay?',
    a: 'Cash on delivery, Telda or InstaPay. The details for Telda and InstaPay are shown at checkout.',
    link: { to: '/shipping', label: 'Read the shipping policy' }
  },
  {
    q: 'How much is delivery?',
    a: 'The fee depends on your governorate. Pick yours at checkout and it is added to your total before you confirm.'
  },
  {
    q: 'Where is my order?',
    a: 'Send us your order number and phone number and we will update you on its status.',
    link: { to: '/track-orders', label: 'Track your order' }
  },
  {
    q: 'Can I return or exchange something?',
    a: 'For hygiene reasons, items cannot be returned or exchanged once delivered. The exceptions are a manufacturing defect, or receiving a different size or color than you ordered.',
    link: { to: '/returns#report', label: 'How to report a problem' }
  },
  {
    q: 'Which colors and sizes are in stock?',
    a: 'Each product page shows the colors and sizes available. Sizes that are sold out are crossed out, and low stock is flagged.'
  },
  {
    q: 'How do I contact IVY?',
    a: 'Use the contact page or message us on Instagram or TikTok @ivywear.eg.',
    link: { to: '/contact', label: 'Contact us' }
  }
]
