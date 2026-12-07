import React, { useEffect } from 'react'
import { useAddProperty } from '../../contexts/AddPropertyContext'
import RentDisplay from '../RentDisplay'
import { useLanguage } from '../../i18n/useLanguage'

const Screen2Pricing = () => {
  const { t, tv } = useLanguage()
  const { formData, updateFormData, errors, clearErrors } =
    useAddProperty()

  const rentPeriods = ['Daily', 'Weekly', 'Monthly', 'Yearly']

  useEffect(() => {
    clearErrors()
  }, [clearErrors])

  return (
    <div className='space-y-4 md:space-y-6 pb-20 md:pb-24'>
      <div className='bg-gradient-to-br from-primary-50 to-primary-50 rounded-lg p-4 md:p-6'>
        <h2 className='text-xl md:text-2xl font-bold text-gray-800 mb-2'>
          {t('addProperty.pricing.title')}
        </h2>
        <p className='text-sm md:text-base text-gray-600'>
          {t('addProperty.pricing.subtitle')}
        </p>
      </div>

      {/* Rent Amount */}
      <div>
        <label className='block text-base md:text-lg font-semibold text-gray-800 mb-2'>
          {t('addProperty.fields.monthlyRentAmount')} {formData.is_rent_negotiable ? '' : '*'}
        </label>
        <div className='relative'>
          <span className='absolute left-3 md:left-4 top-2.5 md:top-3 text-lg md:text-xl font-semibold text-gray-600'>
            ৳
          </span>
          <input
            type='number'
            value={formData.rent_amount_bdt}
            onChange={(e) =>
              updateFormData({ rent_amount_bdt: parseInt(e.target.value) || '' })
            }
            className={`w-full pl-8 md:pl-10 pr-3 md:pr-4 py-2.5 md:py-3 text-sm md:text-base border-2 rounded-lg focus:outline-none transition-all ${
              errors.rent_amount_bdt
                ? 'border-red-500 focus:ring-2 focus:ring-red-500'
                : 'border-gray-300 focus:ring-2 focus:ring-primary-500'
            }`}
            placeholder={t('addProperty.placeholders.rentAmount')}
            min='1'
          />
        </div>
        {errors.rent_amount_bdt && (
          <p className='text-red-500 text-xs md:text-sm mt-2'>{errors.rent_amount_bdt}</p>
        )}
        {formData.rent_amount_bdt && (
          <p className='text-green-600 text-xs md:text-sm mt-2 font-medium'>
            <RentDisplay
              pricing={{
                rent_amount_bdt: formData.rent_amount_bdt,
                is_rent_negotiable: formData.is_rent_negotiable,
              }}
              prefix='৳ '
              suffix={t('addProperty.pricing.perPeriod', {
                period: formData.rent_period
                  ? tv('rentPeriods', formData.rent_period).toLowerCase()
                  : t('addProperty.pricing.periodFallback'),
              })}
            />
          </p>
        )}
      </div>

      <label className='flex items-start gap-3 rounded-lg border border-gray-200 bg-gray-50 p-3 cursor-pointer'>
        <input
          type='checkbox'
          checked={Boolean(formData.is_rent_negotiable)}
          onChange={(e) => updateFormData({ is_rent_negotiable: e.target.checked })}
          className='mt-1 h-4 w-4 text-primary-600 bg-white'
        />
        <span>
          <span className='block text-sm md:text-base font-semibold text-gray-800'>{t('addProperty.fields.rentNegotiable')}</span>
          <span className='block text-xs md:text-sm text-gray-600'>{t('addProperty.fields.rentNegotiableHint')}</span>
        </span>
      </label>

      {/* Rent Period */}
      <div>
        <label className='block text-base md:text-lg font-semibold text-gray-800 mb-3 md:mb-4'>
          {t('addProperty.fields.rentalPeriod')}
        </label>
        <div className='grid grid-cols-2 md:grid-cols-4 gap-2 md:gap-3'>
          {rentPeriods.map((period) => (
            <button
              key={period}
              type='button'
              onClick={() => updateFormData({ rent_period: period })}
              className={`p-3 md:p-4 rounded-lg border-2 transition-all font-semibold text-center ${
                formData.rent_period === period
                  ? 'border-primary-500 bg-primary-50 text-primary-700'
                  : 'border-gray-300 bg-white text-gray-700 hover:border-primary-300'
              }`}
            >
              <span className='text-xl md:text-2xl'>
                {period === 'Daily' && '📅'}
                {period === 'Weekly' && '📆'}
                {period === 'Monthly' && '📊'}
                {period === 'Yearly' && '📈'}
              </span>
              <br />
              <span className='text-xs md:text-sm'>{tv('rentPeriods', period)}</span>
            </button>
          ))}
        </div>
        {errors.rent_period && (
          <p className='text-red-500 text-xs md:text-sm mt-2'>{errors.rent_period}</p>
        )}
      </div>

      {/* Price Examples */}
      {formData.is_rent_negotiable && !formData.rent_amount_bdt && formData.rent_period && (
        <div className='bg-green-50 border border-green-200 rounded-lg p-3 md:p-4'>
          <h3 className='font-semibold text-sm md:text-base text-green-900 mb-2 md:mb-3'>{t('addProperty.pricing.priceSummary')}</h3>
          <div className='space-y-1 md:space-y-2 text-green-800'>
            <p className='text-xs md:text-sm'>
              ðŸ“Œ <strong>{t('addProperty.pricing.basePrice')}</strong>{' '}
              <RentDisplay
                pricing={{
                  rent_amount_bdt: formData.rent_amount_bdt,
                  is_rent_negotiable: formData.is_rent_negotiable,
                }}
                prefix='৳ '
              />
            </p>
            <p className='text-xs'>
              {t('addProperty.pricing.displayedToTenants')}
            </p>
          </div>
        </div>
      )}
      {formData.rent_amount_bdt && formData.rent_period && (
        <div className='bg-green-50 border border-green-200 rounded-lg p-3 md:p-4'>
          <h3 className='font-semibold text-sm md:text-base text-green-900 mb-2 md:mb-3'>{t('addProperty.pricing.priceSummary')}</h3>
          <div className='space-y-1 md:space-y-2 text-green-800'>
            <p className='text-xs md:text-sm'>
              📌 <strong>{t('addProperty.pricing.basePrice')}</strong>{' '}
              <RentDisplay
                pricing={{
                  rent_amount_bdt: formData.rent_amount_bdt,
                  is_rent_negotiable: formData.is_rent_negotiable,
                }}
                prefix='৳ '
                suffix={t('addProperty.pricing.perPeriod', {
                  period: tv('rentPeriods', formData.rent_period).toLowerCase(),
                })}
              />
            </p>
            <p className='text-xs'>
              {t('addProperty.pricing.displayedToTenants')}
            </p>
          </div>
        </div>
      )}

      {/* Tips */}
      <div className='bg-primary-50 border border-primary-200 rounded-lg p-3 md:p-4'>
        <div className='text-xs md:text-sm text-primary-800 space-y-1.5 md:space-y-2'>
          <div>
            💡 <strong>{t('addProperty.tips.label')}</strong> {t('addProperty.pricing.tipResearch')}
          </div>
          <div>{t('addProperty.pricing.tipPremium')}</div>
        </div>
      </div>

      {/* Info Box */}
      <div className='bg-amber-50 border border-amber-200 rounded-lg p-3 md:p-4'>
        <p className='text-xs md:text-sm text-amber-800'>
          ⚠️ <strong>{t('addProperty.tips.noteLabel')}</strong> {t('addProperty.pricing.noteEditLater')}
        </p>
      </div>
    </div>
  )
}

export default Screen2Pricing
