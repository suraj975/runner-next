// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip';

describe('Tooltip', () => {
  it('renders without a provider higher up', () => {
    render(<Tooltip><TooltipTrigger>Send</TooltipTrigger><TooltipContent>Send (Enter)</TooltipContent></Tooltip>);
    expect(screen.getByText('Send')).toBeTruthy();
  });
});
