import { lazy, StrictMode, Suspense, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Link, Route, Routes, useLocation, useNavigationType } from 'react-router'
import './index.css'
import CartPage from './shop/CartPage'
import Checkout from './shop/Checkout'
import Home from './shop/Home'
import ShopLayout from './shop/Layout'
import OrderPage, { TrackPage } from './shop/OrderPage'
import ProductPage from './shop/ProductPage'
import { Spinner } from './ui'

const AdminApp = lazy(() => import('./admin/AdminApp')) // owner-only code stays out of the customer bundle

function NotFound() {
  return (
    <div className="mx-auto max-w-md px-4 py-24 text-center">
      <p className="display text-6xl">Lost?</p>
      <p className="mt-3 text-espresso">That page doesn't exist.</p>
      <Link to="/" className="btn mt-8">Go to the menu</Link>
    </div>
  )
}

// New pages start at the top; back/forward (POP) keeps the browser's own scroll restore.
function ScrollToTop() {
  const { pathname } = useLocation()
  const type = useNavigationType()
  useEffect(() => { if (type !== 'POP') window.scrollTo(0, 0) }, [pathname, type])
  return null
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter basename={import.meta.env.BASE_URL.replace(/\/$/, '')}>
      <ScrollToTop />
      <Routes>
        <Route element={<ShopLayout />}>
          <Route index element={<Home />} />
          <Route path="product/:id" element={<ProductPage />} />
          <Route path="cart" element={<CartPage />} />
          <Route path="checkout" element={<Checkout />} />
          <Route path="track" element={<TrackPage />} />
          <Route path="order/:orderNumber" element={<OrderPage />} />
          <Route path="*" element={<NotFound />} />
        </Route>
        <Route path="admin/*" element={<Suspense fallback={<Spinner />}><AdminApp /></Suspense>} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
)
