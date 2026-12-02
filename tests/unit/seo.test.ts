import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/payload-data', () => ({
  getProducts: async () => [{ slug: 'cup-250' }, { slug: 'lid-118-g' }],
}))

const { BASE_URL, brandName, defaultShareImage, localeUrl, pageAlternates } = await import('@/lib/seo')
const { default: sitemap } = await import('@/app/sitemap')
const { default: robots } = await import('@/app/robots')

describe('page addresses', () => {
  it('serves Arabic without a prefix and English under /en', () => {
    expect(localeUrl('ar', '/products')).toBe(`${BASE_URL}/products`)
    expect(localeUrl('en', '/products')).toBe(`${BASE_URL}/en/products`)
    expect(localeUrl('ar')).toBe(BASE_URL)
    expect(localeUrl('en')).toBe(`${BASE_URL}/en`)
  })

  it('points each language at itself and both at each other, Arabic as the default', () => {
    expect(pageAlternates('en', '/about')).toEqual({
      canonical: `${BASE_URL}/en/about`,
      languages: { ar: `${BASE_URL}/about`, en: `${BASE_URL}/en/about`, 'x-default': `${BASE_URL}/about` },
    })
    expect(pageAlternates('ar', '/about').canonical).toBe(`${BASE_URL}/about`)
  })

  it('uses a share image that loads without a redirect in both languages', () => {
    expect(defaultShareImage('ar')).toBe(`${BASE_URL}/opengraph-image`)
    expect(defaultShareImage('en')).toBe(`${BASE_URL}/en/opengraph-image`)
  })

  it('names the brand in the page language', () => {
    expect(brandName('en')).toBe('Yasmine Plastics')
    expect(brandName('ar')).toBe('ياسمين للبلاستيك')
  })
})

describe('sitemap and robots', () => {
  it('lists every page and every product in both languages', async () => {
    const urls = (await sitemap()).map((e) => e.url)
    for (const path of ['', '/products', '/contact', '/quote', '/about', '/privacy', '/terms', '/products/cup-250', '/products/lid-118-g']) {
      expect(urls).toContain(localeUrl('ar', path))
      expect(urls).toContain(localeUrl('en', path))
    }
    expect(new Set(urls).size).toBe(urls.length)
  })

  it('keeps crawlers out of the admin and points them at the sitemap', () => {
    expect(robots()).toEqual({
      rules: { userAgent: '*', allow: '/', disallow: '/admin' },
      sitemap: `${BASE_URL}/sitemap.xml`,
    })
  })
})
