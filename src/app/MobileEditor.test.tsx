// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EmptyClipPanel, FilmGrid, MobileDock } from './MobileEditor'

let container: HTMLDivElement
afterEach(() => { container?.remove() })
function render(node: React.ReactNode) {
  container = document.createElement('div')
  document.body.append(container)
  act(() => createRoot(container).render(node))
}

describe('EmptyClipPanel', () => {
  it('renders the tutorial and desktop links without a menu tap, alongside the sample action', () => {
    const onSample = vi.fn()
    const links = { about: '/about/', buy: '/buy/', transition: '/datamosh-transition/' }
    render(<EmptyClipPanel links={links} picker={null} onSample={onSample} sampleBusy={false} />)
    expect([...container.querySelectorAll('a')].map(a => a.getAttribute('href')).sort()).toEqual(Object.values(links).sort())
    act(() => container.querySelector('button')!.click())
    expect(onSample).toHaveBeenCalledOnce()
  })
})

describe('FilmGrid', () => {
  it('labels each film tile with its effect and setting, and picks on tap', () => {
    const onPick = vi.fn()
    render(<FilmGrid selected="bloom" onPick={onPick} effects={[{ id: 'bloom', name: 'P-frame duplication', value: 4 }, { id: 'sort', name: 'Residual sort', value: 0 }]} />)
    const tiles = [...container.querySelectorAll<HTMLButtonElement>('.m-film-tile')]
    expect(tiles.map(tile => tile.getAttribute('aria-pressed'))).toEqual(['true', 'false'])
    expect(tiles[0].querySelector('video')?.getAttribute('src')).toBe('/examples/effects/detents/bloom-4.mp4')
    expect(tiles[0].textContent).toContain('at 4×')
    expect(tiles[1].textContent).toContain('fixed recipe')
    act(() => tiles[1].click())
    expect(onPick).toHaveBeenCalledWith('sort')
  })
})

describe('MobileDock', () => {
  it('disables unavailable panels and keeps labels on one fitted line', () => {
    const onTab = vi.fn()
    render(<MobileDock tab="clip" disabledTabs={new Set(['tune', 'section'])} onTab={onTab} exportKey={<button type="button">Download MP4</button>} />)
    const tabs = [...container.querySelectorAll<HTMLButtonElement>('.m-tab')]
    expect(tabs.map(tab => [tab.textContent, tab.disabled])).toEqual([['Clip', false], ['Effect', false], ['Tune', true], ['Section', true]])
    expect(tabs.every(tab => tab.querySelector('[data-fit]'))).toBe(true)
    act(() => tabs[1].click())
    expect(onTab).toHaveBeenCalledWith('effect')
  })
})
