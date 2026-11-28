import React, { useEffect, useRef, useState } from 'react'
import axios from 'axios'
import { Link, useSearchParams } from 'react-router-dom'
import { FiCheckCircle, FiShoppingBag, FiPackage, FiAlertTriangle, FiCreditCard } from 'react-icons/fi'
import { getErrorMessage } from '../../utils/errorUtils'
import type { Order } from '../../types'

const ESEWA_TRANSACTION_KEY = 'esewa_transaction_uuid'

type VerifyState = 'verifying' | 'success' | 'error'

const PaymentSuccessPage = () => {
  const [searchParams] = useSearchParams()
  const data = searchParams.get('data')
  const [state, setState] = useState<VerifyState>(data ? 'verifying' : 'error')
  const [order, setOrder] = useState<Order | null>(null)
  const [error, setError] = useState(
    data ? '' : 'eSewa did not return a payment response. Your order was not placed.'
  )
  const started = useRef(false)

  useEffect(() => {
    if (started.current || !data) return
    started.current = true

    const verify = async () => {
      try {
        const res = await axios.post<Order>(
          `${import.meta.env.VITE_API_URL}/payments/esewa/verify`,
          { data },
          { withCredentials: true }
        )
        setOrder(res.data)
        setState('success')
        sessionStorage.removeItem(ESEWA_TRANSACTION_KEY)
      } catch (err) {
        console.error('eSewa verification error:', err)
        setState('error')
        setError(
          getErrorMessage(
            err,
            'We could not verify your eSewa payment. If you were charged, please contact support.'
          )
        )
      }
    }

    verify()
  }, [data])

  if (state === 'verifying') {
    return (
      <div className='min-h-screen bg-[#0a0f1e] flex items-center justify-center px-4'>
        <div className='text-center max-w-md'>
          <div className='w-16 h-16 mx-auto mb-6 rounded-full border-4 border-slate-700 border-t-emerald-400 animate-spin' />
          <h2 className='text-2xl font-extrabold text-white mb-2'>Verifying payment</h2>
          <p className='text-slate-400 text-sm'>
            Please wait while we confirm your eSewa transaction with the gateway. Do not close this page.
          </p>
        </div>
      </div>
    )
  }

  if (state === 'error') {
    const transactionUuid = sessionStorage.getItem(ESEWA_TRANSACTION_KEY)
    return (
      <div className='min-h-screen bg-[#0a0f1e] flex items-center justify-center px-4'>
        <div className='text-center max-w-lg'>
          <div className='mx-auto w-20 h-20 mb-6 bg-amber-500/15 border border-amber-500/40 rounded-full flex items-center justify-center'>
            <FiAlertTriangle className='w-10 h-10 text-amber-400' />
          </div>
          <h2 className='text-3xl font-extrabold text-white mb-3'>Payment not confirmed</h2>
          <p className='text-slate-400 text-sm mb-4'>{error}</p>
          <p className='text-slate-500 text-xs mb-8'>
            Your order was not placed. If money was deducted, contact support with your transaction
            reference{transactionUuid ? `: ${transactionUuid}` : '.'}
          </p>
          <div className='flex flex-col sm:flex-row gap-3 justify-center'>
            <button
              onClick={() => window.location.reload()}
              className='inline-flex items-center justify-center gap-2 bg-indigo-600 hover:bg-indigo-500 text-white font-semibold px-6 py-3 rounded-xl transition'
            >
              <FiCreditCard className='w-4 h-4' />
              Retry verification
            </button>
            <Link
              to='/cart'
              className='inline-flex items-center justify-center gap-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white font-semibold px-6 py-3 rounded-xl transition'
            >
              <FiShoppingBag className='w-4 h-4' />
              Back to cart
            </Link>
          </div>
          <Link
            to='/checkout'
            className='inline-block mt-4 text-xs font-medium text-slate-500 hover:text-slate-300 transition'
          >
            Start checkout again
          </Link>
        </div>
      </div>
    )
  }

  return (
    <div className='min-h-screen bg-[#0a0f1e] flex items-center justify-center px-4'>
      <div className='text-center max-w-md'>
        <div className='relative mx-auto w-24 h-24 mb-6'>
          <div className='absolute inset-0 bg-emerald-500/20 rounded-full animate-ping' />
          <div className='relative w-24 h-24 bg-emerald-500/20 border border-emerald-500/40 rounded-full flex items-center justify-center'>
            <FiCheckCircle className='w-12 h-12 text-emerald-400' />
          </div>
        </div>
        <h2 className='text-3xl font-extrabold text-white mb-3'>Payment successful</h2>
        <p className='text-slate-400 text-sm mb-6'>
          Your eSewa payment was verified and your order has been placed successfully.
        </p>

        {order && (
          <div className='bg-slate-800/50 border border-slate-700/60 rounded-2xl p-5 mb-8 text-left'>
            <div className='flex items-center justify-between gap-3 mb-3'>
              <div className='flex items-center gap-2'>
                <FiPackage className='w-4 h-4 text-indigo-400' />
                <span className='text-xs font-semibold uppercase tracking-widest text-slate-400'>
                  Order
                </span>
              </div>
              <span className='text-xs font-mono text-slate-400'>
                #{order._id.slice(-8).toUpperCase()}
              </span>
            </div>
            <div className='flex items-center justify-between text-sm'>
              <span className='text-slate-400'>Amount paid</span>
              <span className='text-emerald-400 font-bold'>
                Rs. {order.totalPrice?.toLocaleString()}
              </span>
            </div>
            <div className='flex items-center justify-between text-sm mt-2'>
              <span className='text-slate-400'>Payment status</span>
              <span className='text-emerald-400 font-semibold'>Paid</span>
            </div>
          </div>
        )}

        <div className='flex flex-col sm:flex-row gap-3 justify-center'>
          <Link
            to='/orders'
            className='inline-flex items-center justify-center gap-2 bg-indigo-600 hover:bg-indigo-500 text-white font-semibold px-6 py-3 rounded-xl transition'
          >
            <FiPackage className='w-4 h-4' />
            View my orders
          </Link>
          <Link
            to='/'
            className='inline-flex items-center justify-center gap-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white font-semibold px-6 py-3 rounded-xl transition'
          >
            <FiShoppingBag className='w-4 h-4' />
            Continue shopping
          </Link>
        </div>
      </div>
    </div>
  )
}

export default PaymentSuccessPage
