import React, { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import { HiArrowRight } from 'react-icons/hi'
import { publicProductsAPI } from '../services/api'
import ProductCard from '../components/ProductCard'
import './HomePage.css'

const MARQUEE_WORDS = ['Your Everyday Wingman', 'Cash on delivery', 'New drops']
// Two identical groups slide left by their own width, so one group must be wider than the screen
// (a copy is about 675px). Keep each group under ~8000px: browsers cannot paint wider layers.
const MARQUEE_COPIES = 8
const LATEST_COUNT = 4

// Swap for the campaign photo (landscape, 2400px wide) when it is ready
const HERO_IMAGE = '/IMGs/size-guide-3d.jpg'

const INSTAGRAM_URL = 'https://www.instagram.com/ivywear.eg'
const INSTAGRAM_COUNT = 6

// Shown until the live feed loads, or if it is unavailable: photos in public/IMGs/instagram/1..6.jpg
const LOCAL_POSTS = Array.from({ length: INSTAGRAM_COUNT }, (_, i) => ({
  id: `local-${i + 1}`,
  src: `/IMGs/instagram/${i + 1}.jpg`,
  href: INSTAGRAM_URL
}))

// Accepts a Behold feed ({ posts: [...] }) or the Instagram Graph API shape ({ data: [...] })
const parseFeed = (json) => {
  const items = Array.isArray(json?.posts) ? json.posts : Array.isArray(json?.data) ? json.data : []
  return items
    .map(item => {
      const isVideo = (item.mediaType || item.media_type) === 'VIDEO'
      const src = isVideo
        ? item.thumbnailUrl || item.thumbnail_url || item.mediaUrl || item.media_url
        : item.sizes?.medium?.mediaUrl || item.mediaUrl || item.media_url
      return { id: item.id || src, src, href: item.permalink || INSTAGRAM_URL }
    })
    .filter(post => post.src)
    .slice(0, INSTAGRAM_COUNT)
}

function Home() {
  const [latest, setLatest] = useState([])
  const [loadingProducts, setLoadingProducts] = useState(true)
  const [posts, setPosts] = useState(LOCAL_POSTS)

  useEffect(() => {
    // /api/instagram is the serverless function; set VITE_INSTAGRAM_FEED_URL to use another feed
    const feedUrl = import.meta.env.VITE_INSTAGRAM_FEED_URL || '/api/instagram'
    fetch(feedUrl)
      .then(res => (res.ok ? res.json() : Promise.reject(new Error(res.status))))
      .then(json => {
        const parsed = parseFeed(json)
        if (parsed.length) setPosts(parsed)
      })
      .catch(() => {})
  }, [])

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
          {[0, 1].map(group => (
            <div key={group} className="hm-marquee-group">
              {Array.from({ length: MARQUEE_COPIES }, (_, i) => (
                <React.Fragment key={i}>{marqueeRun}</React.Fragment>
              ))}
            </div>
          ))}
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
          {posts.map(({ id, src, href }, i) => (
            <li key={id}>
              <a
                href={href}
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
