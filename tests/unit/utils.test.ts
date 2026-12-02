import { describe, expect, it } from 'vitest'
import { buildWhatsAppUrl, cn, deriveCapacity, deriveCapacityParts, localizedName } from '@/lib/utils'

type CapacityInput = Parameters<typeof deriveCapacity>[0]
const product = (p: Partial<CapacityInput> & { sizes?: string[]; sizeUnit?: string }): CapacityInput => ({
  capacity: p.capacity,
  capacityAutoGenerate: p.capacityAutoGenerate,
  options: { colors: [], sizes: p.sizes ?? [], sizeUnit: p.sizeUnit },
})

describe('capacity shown on product cards and pages', () => {
  it('spans the smallest to the largest size, whatever order they were entered in', () => {
    expect(deriveCapacity(product({ sizes: ['500', '250', '1000'], sizeUnit: 'ml' }))).toBe('250-1000ml')
  })

  it('shows a single size on its own', () => {
    expect(deriveCapacityParts(product({ sizes: ['750'], sizeUnit: 'ml' }))).toEqual({ range: '750', unit: 'ml' })
  })

  it('ignores sizes that are not numbers', () => {
    expect(deriveCapacity(product({ sizes: ['Large', '2', '1'], sizeUnit: 'L' }))).toBe('1-2L')
  })

  it('shows nothing when there are no sizes', () => {
    expect(deriveCapacity(product({ sizes: [] }))).toBeUndefined()
    expect(deriveCapacity(product({ sizes: ['Large'] }))).toBeUndefined()
  })

  it('uses the capacity typed by hand when auto-generation is off, tidying its spacing', () => {
    expect(deriveCapacityParts(product({ capacityAutoGenerate: false, capacity: '250 - 500 ml', sizes: ['1'] })))
      .toEqual({ range: '250-500', unit: 'ml' })
    expect(deriveCapacity(product({ capacityAutoGenerate: false, capacity: 'One size' }))).toBe('Onesize')
    expect(deriveCapacity(product({ capacityAutoGenerate: false, capacity: '' }))).toBeUndefined()
  })
})

describe('WhatsApp links', () => {
  it('keeps only the digits of the phone number', () => {
    expect(buildWhatsAppUrl('+962 (79) 123-4567')).toBe('https://wa.me/962791234567')
  })

  it('pre-fills the message, encoded so Arabic and symbols survive', () => {
    expect(buildWhatsAppUrl('962791234567', 'كوب 250 & غطاء')).toBe(
      `https://wa.me/962791234567?text=${encodeURIComponent('كوب 250 & غطاء')}`,
    )
  })
})

describe('small helpers', () => {
  it('picks the name in the page language', () => {
    expect(localizedName({ nameEn: 'Cup', nameAr: 'كوب' }, 'en')).toBe('Cup')
    expect(localizedName({ nameEn: 'Cup', nameAr: 'كوب' }, 'ar')).toBe('كوب')
  })

  it('joins class names, skipping empty ones', () => {
    expect(cn('a', undefined, false, null, '', 'b')).toBe('a b')
  })
})
