import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { HiOutlineMagnifyingGlass, HiOutlineXMark } from 'react-icons/hi2'
import { publicProductsAPI, getImageUrl } from '../services/api'
import { effectivePrice, formatEGP, handleImageError } from '../utils/product'
import './SearchPanel.css'

const MAX_RESULTS = 6

export const matchesQuery = (product, query) => {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean)
  const haystack = `${product.title || ''} ${product.category || ''} ${product.description || ''}`.toLowerCase()
  return terms.every(term => haystack.includes(term))
}

function SearchPanel({ onClose }) {
  const [query, setQuery] = useState('')
  const [products, setProducts] = useState([])
  const [status, setStatus] = useState('loading')
  const inputRef = useRef(null)
  const navigate = useNavigate()

  useEffect(() => {
    inputRef.current?.focus()
    publicProductsAPI.getAll()
      .then(data => {
        setProducts(Array.isArray(data) ? data.filter(p => p.inStock) : [])
        setStatus('ready')
      })
      .catch(() => setStatus('error'))
  }, [])

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const trimmed = query.trim()
  const results = useMemo(
    () => (trimmed ? products.filter(p => matchesQuery(p, trimmed)) : []),
    [products, trimmed]
  )

  const submit = (e) => {
    e.preventDefault()
    if (!trimmed) return
    navigate(`/products?q=${encodeURIComponent(trimmed)}`)
    onClose()
  }

  return (
    <>
      <div className="search-scrim" onClick={onClose} />
      <div className="search-panel" role="dialog" aria-label="Search products">
        <form className="search-form" onSubmit={submit} role="search">
          <HiOutlineMagnifyingGlass size={22} aria-hidden="true" />
          <input
            ref={inputRef}
            type="search"
            className="search-input"
            placeholder="Search products"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search products"
            autoComplete="off"
          />
          <button type="button" className="search-close" onClick={onClose} aria-label="Close search">
            <HiOutlineXMark size={24} />
          </button>
        </form>

        <div className="search-body" aria-live="polite">
          {!trimmed ? null : status === 'loading' ? (
            <p className="search-note">Searching…</p>
          ) : status === 'error' ? (
            <p className="search-note">Search is unavailable right now. Please try again.</p>
          ) : results.length === 0 ? (
            <p className="search-note">No products match “{trimmed}”.</p>
          ) : (
            <>
              <ul className="search-results">
                {results.slice(0, MAX_RESULTS).map(product => (
                  <li key={product._id}>
                    <Link to={`/products/${product._id}`} className="search-result" onClick={onClose}>
                      <img
                        src={getImageUrl(product.mainImage)}
                        alt=""
                        className="search-result-img"
                        onError={handleImageError}
                      />
                      <span className="search-result-title">{product.title}</span>
                      <span className="search-result-price">{formatEGP(effectivePrice(product))}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              {results.length > MAX_RESULTS && (
                <button type="button" className="search-all" onClick={submit}>
                  See all {results.length} results
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </>
  )
}

export default SearchPanel
