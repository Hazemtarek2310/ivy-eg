import React, { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { FAQS } from './legalContent'
import './ReturnsPolicy.css'

function Faqs() {
  useEffect(() => {
    document.title = 'FAQs · IVY'
    window.scrollTo(0, 0)
    return () => { document.title = 'IVY - Your Everyday Wingman' }
  }, [])

  return (
    <div className="pol container">
      <header className="pol-head">
        <p className="eyebrow">Help</p>
        <h1 className="display pol-title">FAQs</h1>
        <p className="pol-lead">Quick answers about sizing, payment, delivery and returns.</p>
      </header>

      <div className="faq-list">
        {FAQS.map(({ q, a, link }) => (
          <details key={q} className="faq">
            <summary>{q}</summary>
            <p>{a}</p>
            {link && <Link to={link.to} className="faq-link">{link.label}</Link>}
          </details>
        ))}
      </div>

      <div className="pol-actions">
        <Link to="/contact" className="btn btn--primary">Still need help? Contact us</Link>
      </div>
    </div>
  )
}

export default Faqs
