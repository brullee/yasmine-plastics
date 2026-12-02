import { beforeEach, describe, expect, it, vi } from 'vitest'

const find = vi.hoisted(() => vi.fn())

vi.mock('@payload-config', () => ({ default: {} }))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))
vi.mock('payload', () => ({ getPayload: async () => ({ find, db: {} }) }))

const { getProducts, getProductBySlug, getCategories } = await import('@/lib/payload-data')

const media = (url: string) => ({ url })
const color = (nameEn: string, nameAr = '') => ({ nameEn, nameAr })
const size = (label: string) => ({ label })

// A product as the CMS stores it (depth 1: relationships come back as objects).
const doc = (overrides: Record<string, unknown> = {}) => ({
  slug: 'cup-250',
  nameEn: 'Cup',
  nameAr: 'كوب',
  category: { slug: 'cups', nameEn: 'Cups', nameAr: 'أكواب' },
  image: media('https://media.example.com/cup.webp'),
  colors: [color('White', 'أبيض'), color('Black', 'أسود')],
  sizes: [size('250'), size('500')],
  gallery: [],
  ...overrides,
})

beforeEach(() => { find.mockReset() })

describe('turning CMS products into what the site shows', () => {
  it('keeps names, category and images', async () => {
    find.mockResolvedValue({ docs: [doc()] })
    const [p] = await getProducts()
    expect(p).toMatchObject({
      slug: 'cup-250', nameEn: 'Cup', nameAr: 'كوب',
      category: 'cups', categoryNameEn: 'Cups', categoryNameAr: 'أكواب',
      image: 'https://media.example.com/cup.webp',
    })
  })

  it('leaves out products without a slug, which could never be linked to', async () => {
    find.mockResolvedValue({ docs: [doc(), doc({ slug: '' })] })
    expect(await getProducts()).toHaveLength(1)
  })

  it('lists the colour and size shown in the main photo first', async () => {
    find.mockResolvedValue({ docs: [doc({ mainImageLinkedColors: color('Black'), mainImageLinkedSizes: size('500') })] })
    const [p] = await getProducts()
    expect(p.options.colors?.map((c) => c.en)).toEqual(['Black', 'White'])
    expect(p.options.sizes).toEqual(['500', '250'])
  })

  it('falls back to the English colour name when the Arabic one is missing', async () => {
    find.mockResolvedValue({ docs: [doc({ colors: [color('Clear')] })] })
    const [p] = await getProducts()
    expect(p.options.colors).toEqual([{ en: 'Clear', ar: 'Clear' }])
  })

  it('collects compatible lids from the options and from paired gallery photos, once each', async () => {
    find.mockResolvedValue({
      docs: [doc({
        compatibleLidOptions: [{ slug: 'lid-a' }],
        gallery: [
          { image: media('https://m/1.webp'), pairedLid: { slug: 'lid-a' } },
          { image: media('https://m/2.webp'), pairedLid: { slug: 'lid-b' } },
          { image: media('https://m/3.webp'), pairedLid: { slug: 'lid-b' }, showInLidGallery: false },
        ],
      })],
    })
    const [p] = await getProducts()
    expect(p.compatibleLids).toEqual(['lid-a', 'lid-b'])
    // A photo hidden from the lid gallery still links the lid, but isn't shown with it.
    expect(p.pairingImages).toEqual({ 'lid-a': ['https://m/1.webp'], 'lid-b': ['https://m/2.webp'] })
    expect(p.gallery).toEqual(['https://m/1.webp', 'https://m/2.webp', 'https://m/3.webp'])
  })

  it('switches to the photo linked to a colour or size, the first one winning', async () => {
    find.mockResolvedValue({
      docs: [doc({
        mainImageLinkedColors: color('White'),
        gallery: [
          { image: media('https://m/black.webp'), linkedColors: color('Black'), linkedSizes: size('500') },
          { image: media('https://m/black-2.webp'), linkedColors: color('Black') },
        ],
      })],
    })
    const [p] = await getProducts()
    expect(p.options.colorImageMap).toEqual({ White: 'https://media.example.com/cup.webp', Black: 'https://m/black.webp' })
    expect(p.options.sizeImageMap).toEqual({ '500': 'https://m/black.webp' })
  })

  it('serves locally stored files from the site itself, not their absolute origin', async () => {
    find.mockResolvedValue({ docs: [doc({ image: media('http://localhost:3000/api/media/file/cup.webp') })] })
    expect((await getProducts())[0].image).toBe('/api/media/file/cup.webp')
  })

  it('keeps R2 URLs exactly as stored, without encoding them twice', async () => {
    find.mockResolvedValue({ docs: [doc({ image: media('https://media.example.com/uuid/cup%20%232.webp') })] })
    expect((await getProducts())[0].image).toBe('https://media.example.com/uuid/cup%20%232.webp')
  })

  it('has no image rather than a broken one when the photo is missing', async () => {
    find.mockResolvedValue({ docs: [doc({ image: null })] })
    expect((await getProducts())[0].image).toBe('')
  })
})

describe('finding a product from its URL', () => {
  it('matches a link typed or shared in different case', async () => {
    find.mockResolvedValue({ docs: [doc()] })
    await getProductBySlug('Cup-250')
    expect(find).toHaveBeenCalledWith(expect.objectContaining({ where: { slug: { equals: 'cup-250' } } }))
  })

  it('returns nothing for an unknown product, so the page can 404', async () => {
    find.mockResolvedValue({ docs: [] })
    expect(await getProductBySlug('nope')).toBeNull()
  })
})

describe('surviving the database waking up', () => {
  it('retries when Neon drops the connection', async () => {
    find
      .mockRejectedValueOnce(new Error('Failed query', { cause: new Error('Connection terminated unexpectedly') }))
      .mockResolvedValue({ docs: [{ slug: 'cups', nameEn: 'Cups', nameAr: 'أكواب' }] })
    expect(await getCategories()).toEqual([{ slug: 'cups', nameEn: 'Cups', nameAr: 'أكواب', image: '' }])
    expect(find).toHaveBeenCalledTimes(2)
  })

  it('does not retry a real query error', async () => {
    find.mockRejectedValue(new Error('column "nope" does not exist'))
    await expect(getCategories()).rejects.toThrow('does not exist')
    expect(find).toHaveBeenCalledTimes(1)
  })
})
