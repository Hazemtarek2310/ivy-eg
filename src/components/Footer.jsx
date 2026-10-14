import React, { useState } from 'react'
import { Link } from 'react-router-dom'
import { contactAPI } from '../services/api'
import './Footer.css'

// Set to e.g. ' and get 10% off' once a welcome promo code exists in the admin
const NEWSLETTER_OFFER = ''

const COLUMNS = [
  {
    title: 'Contact us',
    links: [
      { to: '/contact', label: 'Contact' },
      { to: '/faqs', label: 'FAQs' }
    ]
  },
  {
    title: 'Client services',
    links: [
      { to: '/track-orders', label: 'Track your order' },
      { to: '/returns#report', label: 'Make a return' }
    ]
  },
  {
    title: 'Company',
    links: [
      { to: '/returns', label: 'Returns & exchanges' },
      { to: '/privacy', label: 'Privacy policy' },
      { to: '/shipping', label: 'Shipping policy' },
      { to: '/terms', label: 'Terms & conditions' }
    ]
  },
  {
    title: 'Social',
    links: [
      { href: 'https://www.instagram.com/ivywear.eg', label: 'Instagram' },
      { href: 'https://www.tiktok.com/@ivywear.eg', label: 'TikTok' },
      { href: 'https://linktr.ee/ivyeg', label: 'Linktree' }
    ]
  }
]

function Footer() {
  const [email, setEmail] = useState('')
  const [status, setStatus] = useState('idle')
  const [message, setMessage] = useState('')

  const subscribe = async (e) => {
    e.preventDefault()
    if (!/\S+@\S+\.\S+/.test(email)) {
      setStatus('error')
      setMessage('Enter a valid email address.')
      return
    }
    setStatus('loading')
    try {
      await contactAPI.sendMessage({
        name: 'Newsletter signup',
        email: email.trim(),
        phone: 'N/A',
        comment: 'Please add this email to the IVY newsletter.'
      })
      setStatus('success')
      setMessage('Thanks, you are on the list.')
      setEmail('')
    } catch (error) {
      setStatus('error')
      setMessage(error.message || 'Could not sign you up. Please try again.')
    }
  }

  return (
    <footer className="footer">
      <div className="footer-inner">
        <div className="footer-news">
          <h2 className="footer-news-title">Newsletter | subscribe &amp; stay in the loop</h2>
          <p className="footer-news-text">Receive news about IVY drops, restocks and sales.</p>

          <form className="footer-news-form" onSubmit={subscribe} noValidate>
            <label className="sr-only" htmlFor="footer-email">Email address</label>
            <input
              id="footer-email"
              type="email"
              className="footer-news-input"
              placeholder="Enter your email address"
              value={email}
              onChange={(e) => { setEmail(e.target.value); if (status !== 'loading') setStatus('idle') }}
              autoComplete="email"
              aria-invalid={status === 'error'}
              aria-describedby="footer-news-status"
            />
            <button type="submit" className="footer-news-submit" disabled={status === 'loading'}>
              <span aria-hidden="true">→</span>
              {status === 'loading' ? 'Signing up…' : `Sign up${NEWSLETTER_OFFER}`}
            </button>
            <p
              id="footer-news-status"
              className={`footer-news-status ${status === 'error' ? 'is-error' : ''}`}
              role="status"
            >
              {status === 'success' || status === 'error' ? message : ''}
            </p>
          </form>

          <p className="footer-fine">
            By subscribing you agree to receive commercial communications from IVY by email. See our{' '}
            <Link to="/privacy">Privacy Policy</Link>.
          </p>
        </div>

        <nav className="footer-cols" aria-label="Footer">
          {COLUMNS.map(({ title, links }) => (
            <div key={title} className="footer-col">
              <h3 className="footer-col-title">
                {title}
                <sup>{links.length}</sup>
              </h3>
              <ul>
                {links.map(({ to, href, label }) => (
                  <li key={label}>
                    {to ? (
                      <Link to={to}>{label}</Link>
                    ) : (
                      <a href={href} target="_blank" rel="noopener noreferrer">{label}</a>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
      </div>

      <span className="footer-wordmark" aria-hidden="true">ivy</span>
      <img src="/IMGs/IVY-03.png" alt="" className="footer-mark" aria-hidden="true" />
      <p className="footer-legal">IVY &reg; Your everyday wingman</p>
    </footer>
  )
}

export default Footer
