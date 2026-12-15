import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { recordVisit, removeVisits, visits, visitUrl } from '@/renderer/components/media/browserVisits';
import BrowserHistory from '@/renderer/components/media/BrowserHistory';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
afterEach(() => {
  cleanup();
  localStorage.clear();
});

it('keeps recent pages searchable per owner and never restores deleted titles', () => {
  recordVisit('a', 'https://example.com/page');
  recordVisit('a', 'https://example.com/page', 'Report');
  recordVisit('b', 'https://example.com/b');
  recordVisit('a', 'https://example.com/second');
  recordVisit('a', 'https://example.com/page');
  expect(visits('a').map((row) => row.title)).toEqual(['Report', 'example.com']);
  removeVisits('a', 'https://example.com/page');
  recordVisit('a', 'https://example.com/page', 'Report');
  expect(visits('a')).toHaveLength(1);
  removeVisits('a');
  expect(visits('a')).toHaveLength(0);
  expect(visits('b')).toHaveLength(1);
});

it('filters credentials and non-web URLs', () => {
  for (const url of [
    'javascript:alert(1)',
    'file:///test',
    'about:blank',
    'https://a:b@site.org',
    'https://site.org/oauth/callback',
    'https://site.org/?code=123',
    'https://site.org/?access_token=xx',
    'https://site.org/?X-Amz-Signature=123',
  ])
    expect(visitUrl(url)).toBeUndefined();
  expect(visitUrl('https://site.org/#access_token=123')).toBe('https://site.org/');
  expect(visitUrl('https://site.org/?q=book')).toBe('https://site.org/?q=book');
});

it('opens the history menu, filters entries and navigates only to the selected page', async () => {
  recordVisit('a', 'https://alpha.example/');
  recordVisit('a', 'https://beta.example/');
  const navigate = vi.fn();
  render(<BrowserHistory owner='a' navigate={navigate} />);
  fireEvent.click(screen.getByRole('button', { name: 'preview.browser.history.title' }));
  const search = await screen.findByRole('searchbox');
  fireEvent.change(search, { target: { value: 'alpha' } });
  expect(screen.queryByText('beta.example')).toBeNull();
  fireEvent.click(screen.getByText('alpha.example'));
  expect(navigate).toHaveBeenCalledWith('https://alpha.example/');
});
