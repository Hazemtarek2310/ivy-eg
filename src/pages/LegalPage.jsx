import React, { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { LEGAL_PAGES, UPDATED } from './legalContent'
import './ReturnsPolicy.css'

function LegalPage({ page }) {
  const content = LEGAL_PAGES[page]

  useEffect(() => {
    document.title = `${content.title} · IVY`
    window.scrollTo(0, 0)
    return () => { document.title = 'IVY - Your Everyday Wingman' }
  }, [content])

  return (
    <div className="pol container">
      <header className="pol-head">
        <p className="eyebrow">Policy · Updated {UPDATED}</p>
        <h1 className="display pol-title">{content.title}</h1>
        <p className="pol-lead">{content.lead}</p>
      </header>

      {content.sections.map(({ heading, body }) => (
        <section key={heading} className="pol-section pol-prose">
          <h2 className="pol-section-title">{heading}</h2>
          {body.map(text => <p key={text}>{text}</p>)}
        </section>
      ))}

      <div className="pol-actions">
        <Link to="/contact" className="btn btn--primary">Contact us</Link>
        <Link to="/returns" className="btn btn--ghost">Returns &amp; exchanges</Link>
      </div>
    </div>
  )
}

export default LegalPage
