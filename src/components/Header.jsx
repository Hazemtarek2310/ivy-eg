import React, { useState, useEffect } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { HiOutlineShoppingBag, HiOutlineBars2, HiOutlineXMark, HiOutlineUser, HiOutlineMagnifyingGlass } from 'react-icons/hi2'
import { useCart } from '../context/CartContext'
import { useUser } from '../context/UserContext'
import SearchPanel from './SearchPanel'
import './Header.css'

const NAV_LINKS = [
  { to: '/products', label: 'Shop' },
  { to: '/size-guide', label: 'Size guide' },
  { to: '/contact', label: 'Contact' }
]

const MOBILE_LINKS = [{ to: '/', label: 'Home' }, ...NAV_LINKS]

const HEADER_HEIGHT = 56

function Header() {
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false)
  const [pastHero, setPastHero] = useState(false)
  const [showUserMenu, setShowUserMenu] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()
  const { getCartCount } = useCart()
  const { isAuthenticated, user, logout } = useUser()
  const cartCount = getCartCount()

  const isActive = (to) => (to === '/' ? location.pathname === '/' : location.pathname.startsWith(to))

  // The bar is transparent over the home hero and turns solid once the hero scrolls under it
  const isHome = location.pathname === '/'

  useEffect(() => {
    if (!isHome) return undefined
    const handleScroll = () => {
      const hero = document.querySelector('.hm-hero')
      const heroEnd = hero ? hero.offsetHeight : window.innerHeight
      setPastHero(window.scrollY > heroEnd - HEADER_HEIGHT)
    }
    handleScroll()
    window.addEventListener('scroll', handleScroll, { passive: true })
    window.addEventListener('resize', handleScroll)
    return () => {
      window.removeEventListener('scroll', handleScroll)
      window.removeEventListener('resize', handleScroll)
    }
  }, [isHome])

  const overHero = isHome && !pastHero && !isMobileMenuOpen && !searchOpen

  useEffect(() => {
    // Close menus when route changes
    setIsMobileMenuOpen(false)
    setShowUserMenu(false)
    setSearchOpen(false)
  }, [location])

  useEffect(() => {
    // Prevent scrolling when mobile menu is open
    if (isMobileMenuOpen) {
      document.body.style.overflow = 'hidden'
    } else {
      document.body.style.overflow = 'unset'
    }

    return () => {
      document.body.style.overflow = 'unset'
    }
  }, [isMobileMenuOpen])

  const handleCartClick = () => {
    navigate('/cart')
  }

  const toggleMobileMenu = () => {
    setIsMobileMenuOpen(!isMobileMenuOpen)
  }

  return (
    <>
      <header className={`header ${overHero ? 'header--over-hero' : ''}`}>
        <div className="header-container">
          {/* Desktop: pages left, logo centre, account and bag right */}
          <div className="header-desktop">
            <nav className="header-nav" aria-label="Main">
              {NAV_LINKS.map(({ to, label }) => (
                <Link key={to} to={to} className={isActive(to) ? 'active' : ''}>
                  {label}
                </Link>
              ))}
            </nav>

            <Link to="/" className="logo-center" aria-label="IVY home">
              <img src="/IMGs/IVY-03.png" alt="IVY" className="logo-img" />
            </Link>

            <div className="header-actions">
              <button className="icon-btn" onClick={() => setSearchOpen(true)} aria-label="Search products">
                <HiOutlineMagnifyingGlass size={22} />
              </button>

              {isAuthenticated && (
                <div className="user-menu-wrapper">
                  <button
                    className="icon-btn"
                    onClick={() => setShowUserMenu(!showUserMenu)}
                    aria-label="Account"
                    aria-expanded={showUserMenu}
                  >
                    {user?.picture ? (
                      <img src={user.picture} alt={user.fullName} className="user-avatar" />
                    ) : (
                      <HiOutlineUser size={22} />
                    )}
                  </button>
                  {showUserMenu && (
                    <div className="user-menu">
                      <div className="user-menu-header">
                        <p className="user-name">{user?.fullName}</p>
                        <p className="user-email">{user?.email}</p>
                      </div>
                      <Link to="/track-orders" className="user-menu-item">
                        My Orders
                      </Link>
                      <button
                        className="user-menu-item logout"
                        onClick={() => {
                          logout()
                          setShowUserMenu(false)
                        }}
                      >
                        Sign Out
                      </button>
                    </div>
                  )}
                </div>
              )}

              <button className="icon-btn cart-btn" onClick={handleCartClick} aria-label={`Bag, ${cartCount} items`}>
                <HiOutlineShoppingBag size={22} />
                {cartCount > 0 && <span className="cart-count">{cartCount}</span>}
              </button>
            </div>
          </div>

          {/* Mobile */}
          <div className="header-mobile">
            <button
              className="icon-btn"
              onClick={toggleMobileMenu}
              aria-label="Toggle menu"
            >
              {isMobileMenuOpen ? <HiOutlineXMark size={24} /> : <HiOutlineBars2 size={24} />}
            </button>

            <Link to="/" className="logo-mobile" aria-label="IVY home">
              <img src="/IMGs/IVY-03.png" alt="IVY" className="logo-img" />
            </Link>

            <div className="header-mobile-actions">
              <button className="icon-btn" onClick={() => setSearchOpen(true)} aria-label="Search products">
                <HiOutlineMagnifyingGlass size={22} />
              </button>
              <button className="icon-btn cart-btn" onClick={handleCartClick} aria-label={`Bag, ${cartCount} items`}>
                <HiOutlineShoppingBag size={22} />
                {cartCount > 0 && <span className="cart-count">{cartCount}</span>}
              </button>
            </div>
          </div>
        </div>
      </header>

      {searchOpen && <SearchPanel onClose={() => setSearchOpen(false)} />}

      {/* Mobile Menu Overlay */}
      {isMobileMenuOpen && (
        <div className="mobile-menu-overlay" onClick={toggleMobileMenu} />
      )}

      {/* Mobile Menu */}
      <div className={`mobile-menu ${isMobileMenuOpen ? 'open' : ''}`}>
        <nav className="mobile-nav">
          {MOBILE_LINKS.map(({ to, label }, i) => (
            <Link key={to} to={to} className={isActive(to) ? 'active' : ''}>
              <span className="nav-number">{String(i + 1).padStart(2, '0')}</span>
              <span className="nav-text">{label}</span>
            </Link>
          ))}
          {isAuthenticated && (
            <Link
              to="/track-orders"
              className={isActive('/track-orders') ? 'active' : ''}
            >
              <span className="nav-number">{String(MOBILE_LINKS.length + 1).padStart(2, '0')}</span>
              <span className="nav-text">My Orders</span>
            </Link>
          )}
        </nav>

        <div className="mobile-menu-footer">
          <p className="mobile-menu-slogan">Your Everyday Wingman</p>
        </div>
      </div>
    </>
  )
}

export default Header
