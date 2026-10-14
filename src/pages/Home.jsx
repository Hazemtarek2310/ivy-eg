import React, { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import { HiArrowRight } from 'react-icons/hi'
import { publicProductsAPI } from '../services/api'
import ProductCard from '../components/ProductCard'
import './HomePage.css'

const MARQUEE_WORDS = ['Your Everyday Wingman', 'Cash on delivery', 'New drops']
const LATEST_COUNT = 4

// Swap for the campaign photo (landscape, 2400px wide) when it is ready
const HERO_IMAGE = '/IMGs/size-guide-3d.jpg'

// Six recent Instagram photos (portrait, 3:4). Drop the files in public/IMGs/instagram/ and
// keep these names; a missing file simply leaves an empty tile.
const INSTAGRAM_POSTS = [1, 2, 3, 4, 5, 6].map(n => `/IMGs/instagram/${n}.jpg`)

function Home() {
  const [latest, setLatest] = useState([])
  const [loadingProducts, setLoadingProducts] = useState(true)

  useEffect(() => {
    publicProductsAPI.getAll()
      .then(data => {
        const inStock = Array.isArray(data) ? data.filter(p => p.inStock) : []
        inStock.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
        setLatest(inStock.slice(0, LATEST_COUNT))
      })
      .catch(() => setLatest([]))
      .finally(() => setLoadingProducts(false))
  }, [])

  const marqueeRun = MARQUEE_WORDS.map(word => (
    <span key={word} className="hm-marquee-item">{word}<span className="hm-marquee-dot" aria-hidden="true" /></span>
  ))

  return (
    <div className="hm">
      <section className="hm-hero">
        <img src={HERO_IMAGE} alt="" className="hm-hero-img" fetchpriority="high" />
        <div className="hm-hero-shade" aria-hidden="true" />
        <h1 className="sr-only">IVY, your everyday wingman</h1>
        <div className="hm-hero-bar">
          <p className="hm-hero-tag">NEW DROP | LIVE NOW</p>
          <div className="hm-hero-actions">
            <Link to="/products" className="hm-hero-btn">SHOP NOW</Link>
            <Link to="/track-orders" className="hm-hero-btn">TRACK ORDER</Link>
          </div>
        </div>
      </section>

      <div className="hm-marquee" aria-label={MARQUEE_WORDS.join(', ')}>
        <div className="hm-marquee-track" aria-hidden="true">
          {marqueeRun}
          {marqueeRun}
          {marqueeRun}
          {marqueeRun}
        </div>
      </div>

      <section className="hm-latest container" aria-labelledby="latest-title">
        <div className="hm-section-head">
          <div>
            <p className="eyebrow">Just landed</p>
            <h2 id="latest-title" className="display hm-section-title">Latest drop</h2>
          </div>
          <Link to="/products" className="hm-link">View all <HiArrowRight size={16} /></Link>
        </div>

        {loadingProducts ? (
          <div className="pcard-grid" aria-busy="true">
            {Array.from({ length: LATEST_COUNT }, (_, i) => <div key={i} className="hm-skel" />)}
          </div>
        ) : latest.length > 0 ? (
          <div className="pcard-grid">
            {latest.map(product => <ProductCard key={product._id} product={product} />)}
          </div>
        ) : (
          <div className="hm-empty">
            <p className="display hm-empty-title">New drop coming soon</p>
            <p className="hm-muted">Follow <a href="https://www.instagram.com/ivywear.eg" target="_blank" rel="noopener noreferrer">@ivywear.eg</a> to be first to know.</p>
          </div>
        )}
      </section>

      <section className="hm-insta" aria-label="IVY on Instagram">
        <ul className="hm-insta-grid">
          {INSTAGRAM_POSTS.map((src, i) => (
            <li key={src}>
              <a
                href="https://www.instagram.com/ivywear.eg"
                target="_blank"
                rel="noopener noreferrer"
                className="hm-insta-tile"
                aria-label={`Instagram post ${i + 1}, open @ivywear.eg`}
              >
                <img
                  src={src}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  onError={(e) => { e.currentTarget.remove() }}
                />
              </a>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

export default Home
