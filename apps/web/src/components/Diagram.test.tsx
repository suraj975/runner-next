// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mermaid = vi.hoisted(() => ({
  initialize: vi.fn(),
  parse: vi.fn(async (code: string) => { if (code.includes('-->>')) throw new Error('Parse error on line 3:\n...B -->> C\n-----^'); return {}; }),
  render: vi.fn(async (_id: string, code: string) => {
    if (code.includes('-->>')) throw new Error('Parse error on line 3: unexpected -->>');
    return { svg: '<svg data-testid="drawn"><text>Admin opens Refunds</text></svg>' };
  }),
}));
vi.mock('mermaid', () => ({ default: mermaid }));

import { Markdown } from './Markdown';

afterEach(cleanup);

const FLOW = 'flowchart TD\n  A[Admin opens Refunds] --> B[RefundTable loads]';

describe('a mermaid block in Markdown (plan 47)', () => {
  it('is drawn as a diagram, in strict mode, with the text around it kept', async () => {
    render(<Markdown text={`The flow:\n\n\`\`\`mermaid\n${FLOW}\n\`\`\`\n\nThat is all.`} />);
    await waitFor(() => expect(screen.getByTestId('drawn')).toBeTruthy());
    expect(mermaid.initialize).toHaveBeenCalledWith(expect.objectContaining({ securityLevel: 'strict', startOnLoad: false }));
    expect(screen.getByText('The flow:')).toBeTruthy();
    expect(screen.getByText('That is all.')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Diagram' })).toBeTruthy();
  });

  it('Code shows the text; Copy copies it; Open larger shows it in a dialog', async () => {
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    render(<Markdown text={`\`\`\`mermaid\n${FLOW}\n\`\`\``} />);
    await waitFor(() => expect(screen.getByTestId('drawn')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: 'Open larger' }));
    expect(screen.getByRole('dialog', { name: 'Diagram' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    expect(screen.getByText(/Admin opens Refunds\] --> B/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(FLOW);
  });

  it('a block it cannot draw shows why, and its text', async () => {
    render(<Markdown text={'```mermaid\nflowchart TD\n  A --> B\n  B -->> C\n```'} />);
    await waitFor(() => expect(screen.getByText(/could not be drawn/)).toBeTruthy());
    expect(screen.getByText(/\(Parse error on line 3:\)/)).toBeTruthy();
    expect(mermaid.render).not.toHaveBeenCalledWith(expect.anything(), expect.stringContaining('-->>'));
    expect(screen.getByText(/B -->> C/)).toBeTruthy();
  });

  it('other code blocks stay code', () => {
    render(<Markdown text={'```ts\nconst a = 1;\n```'} />);
    expect(screen.queryByRole('img', { name: 'Diagram' })).toBeNull();
    expect(screen.getByText('const a = 1;')).toBeTruthy();
  });
});
