// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { ThemeMenu, ThemePicker } from './ThemePicker';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from './shadcn/dropdown-menu';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
afterEach(cleanup);
const COLORS = ['Slate', 'Graphite', 'Midnight', 'Lagoon', 'Plum', 'Sand'];

describe('the theme choice (plan 70)', () => {
  it('in a phone\'s drawer: light or dark, and a colour', () => {
    render(<ThemePicker />);
    const colours = within(screen.getByRole('radiogroup', { name: 'Colour' }));
    expect(colours.getAllByRole('radio').map(r => r.textContent)).toEqual(COLORS);
    expect(colours.getByRole('radio', { name: 'Slate' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(colours.getByRole('radio', { name: 'Lagoon' }));
    expect(colours.getByRole('radio', { name: 'Lagoon' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Light or dark' })).getByRole('radio', { name: 'Dark' }));
    expect(document.documentElement.dataset).toMatchObject({ color: 'lagoon', theme: 'dark' });
  });

  it('in the account menu: the menu stays open, so colours can be compared', () => {
    render(<DropdownMenu defaultOpen><DropdownMenuTrigger>Account</DropdownMenuTrigger><DropdownMenuContent><ThemeMenu /></DropdownMenuContent></DropdownMenu>);
    for (const name of [...COLORS, 'System', 'Light', 'Dark']) expect(screen.getByRole('menuitemradio', { name })).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Plum' }));
    expect(screen.getByRole('menuitemradio', { name: 'Plum' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Light' }));
    expect(document.documentElement.dataset).toMatchObject({ color: 'plum', theme: 'light' });
  });
});
