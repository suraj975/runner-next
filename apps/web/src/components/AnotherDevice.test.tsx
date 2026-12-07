// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';

const signInCode = vi.fn(async () => 'rn_c_phone');
vi.mock('../lib/api', () => ({ api: { signInCode: () => signInCode() } }));
const { AnotherDevice } = await import('./AnotherDevice');

afterEach(cleanup);

describe('AnotherDevice', () => {
  it('makes a one-time link for this page\'s address, and says how long it lasts', async () => {
    render(<AnotherDevice origin="http://192.0.2.10:5173" />);
    fireEvent.click(screen.getByRole('button', { name: 'Make a sign-in link' }));
    expect(await screen.findByText('http://192.0.2.10:5173/#/sign-in?code=rn_c_phone')).toBeTruthy();
    expect(screen.getByText(/works once, for ten minutes/)).toBeTruthy();
  });

  it('opened on localhost, it says a phone needs this computer\'s address instead', async () => {
    render(<AnotherDevice origin="http://localhost:5173" />);
    fireEvent.click(screen.getByRole('button', { name: 'Make a sign-in link' }));
    expect(await screen.findByText(/replace localhost with this computer's address/)).toBeTruthy();
  });
});
