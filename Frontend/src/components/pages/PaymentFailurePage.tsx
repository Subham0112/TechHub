import React from 'react'
import { Link } from 'react-router-dom'
import { FiXCircle, FiShoppingBag, FiRefreshCw } from 'react-icons/fi'

const PaymentFailurePage = () => (
  <div className='min-h-screen bg-[#0a0f1e] flex items-center justify-center px-4'>
    <div className='text-center max-w-lg'>
      <div className='mx-auto w-24 h-24 mb-6 bg-rose-500/15 border border-rose-500/40 rounded-full flex items-center justify-center'>
        <FiXCircle className='w-12 h-12 text-rose-400' />
      </div>
      <h2 className='text-3xl font-extrabold text-white mb-3'>Payment failed</h2>
      <p className='text-slate-400 text-sm mb-3'>
        Your eSewa payment was cancelled or could not be completed.
      </p>
      <p className='text-slate-500 text-xs mb-8'>
        Your order was not placed and no payment has been confirmed. You can try again from
        checkout or choose another payment method.
      </p>
      <div className='flex flex-col sm:flex-row gap-3 justify-center'>
        <Link
          to='/checkout'
          className='inline-flex items-center justify-center gap-2 bg-indigo-600 hover:bg-indigo-500 text-white font-semibold px-6 py-3 rounded-xl transition'
        >
          <FiRefreshCw className='w-4 h-4' />
          Try again
        </Link>
        <Link
          to='/cart'
          className='inline-flex items-center justify-center gap-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-white font-semibold px-6 py-3 rounded-xl transition'
        >
          <FiShoppingBag className='w-4 h-4' />
          Back to cart
        </Link>
      </div>
    </div>
  </div>
)

export default PaymentFailurePage
