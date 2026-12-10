// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { Composer } from './Composer';
import { FakeRecognition, installFakeSpeech } from '../lib/fake-speech';

afterEach(cleanup);

const props = { canSend: true, fixed: false, status: '', pills: [] };

describe('Composer', () => {
  it('while a phase runs there is one Send button and no Send back to fix', () => {
    render(<Composer {...props} onSend={vi.fn(async () => {})} />);
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send back to fix' })).toBeNull();
  });

  it('at the push approval, Enter asks and nothing moves', async () => {
    const onSend = vi.fn(async () => {});
    const onSendBackToFix = vi.fn(async () => {});
    render(<Composer {...props} onSend={onSend} onSendBackToFix={onSendBackToFix} />);
    const box = screen.getByRole('textbox', { name: 'Message the agent' });
    fireEvent.change(box, { target: { value: 'why a div here?' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('why a div here?'));
    expect(onSendBackToFix).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Ask' })).toBeTruthy();
  });

  it('Send back to fix sends the text as the feedback, and works with an empty box', async () => {
    const onSendBackToFix = vi.fn(async () => {});
    render(<Composer {...props} onSend={vi.fn(async () => {})} onSendBackToFix={onSendBackToFix} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send back to fix' }));
    await waitFor(() => expect(onSendBackToFix).toHaveBeenCalledWith(''));
    fireEvent.change(screen.getByRole('textbox', { name: 'Message the agent' }), { target: { value: 'Change all three' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send back to fix' }));
    await waitFor(() => expect(onSendBackToFix).toHaveBeenLastCalledWith('Change all three'));
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Message the agent' }) as HTMLTextAreaElement).value).toBe(''));
  });

  it('at the PR approval the box has Ask and Send changes to Fix: Enter asks, the button sends the text as the round\'s brief, and an empty box cannot send it', async () => {
    const onContinue = vi.fn(async () => {});
    const onSend = vi.fn(async () => {});
    render(<Composer {...props} onSend={onSend} onContinue={onContinue} />);
    expect(screen.queryByRole('button', { name: 'Send back to fix' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue with changes' })).toBeNull();
    const button = screen.getByRole('button', { name: 'Send changes to Fix' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const box = screen.getByRole('textbox', { name: 'Message the agent' }) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'Why a div here?' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Why a div here?'));
    expect(onContinue).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: 'And the test?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(onSend).toHaveBeenLastCalledWith('And the test?'));
    fireEvent.change(box, { target: { value: 'Rename the button to Save' } });
    fireEvent.click(button);
    await waitFor(() => expect(onContinue).toHaveBeenCalledWith('Rename the button to Save'));
    await waitFor(() => expect(box.value).toBe(''));
    expect(screen.getByText(/Send changes to Fix: your text is the brief for a new round on the same branch and pull request/)).toBeTruthy();
  });

  it('on a finished job the box is in Answers only mode: Ask and Enter ask, and nothing else is offered', async () => {
    const onSend = vi.fn(async () => {});
    render(<Composer {...props} onSend={onSend} answersOnly status="Done" />);
    expect(screen.getByText(/Answers only/)).toBeTruthy();
    expect(screen.getByText(/the agent answers from the job's record; nothing can be changed/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send changes to Fix' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue with changes' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send back to fix' })).toBeNull();
    const box = screen.getByRole('textbox', { name: 'Message the agent' }) as HTMLTextAreaElement;
    expect(box.placeholder).toBe('Ask about this job…');
    fireEvent.change(box, { target: { value: 'Why a div here?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('Why a div here?'));
    expect(screen.queryByText(/messages reach the agent at its next step/)).toBeNull();
  });
});

describe('Composer attachments', () => {
  const png = (name = 'shot.png', size = 2048) => new File([new Uint8Array(size)], name, { type: 'image/png' });
  const md = (name = 'notes.md') => new File(['# notes'], name, { type: 'text/markdown' });
  const pick = (files: File[]) => fireEvent.change(screen.getByLabelText('Choose files'), { target: { files } });
  const box = () => screen.getByRole('textbox', { name: 'Message the agent' }) as HTMLTextAreaElement;
  let urls = 0;
  beforeEach(() => {
    urls = 0;
    URL.createObjectURL = vi.fn(() => `blob:thumb-${++urls}`);
    URL.revokeObjectURL = vi.fn();
  });

  it('the paperclip adds files as chips: an image with its thumbnail, a text file with its name and size, each removable', () => {
    render(<Composer {...props} onSend={vi.fn(async () => {})} upload={vi.fn(async () => 'u')} />);
    expect(screen.getByRole('button', { name: 'Attach files' })).toBeTruthy();
    pick([png(), md()]);
    const chips = screen.getByRole('list', { name: 'Attached files' });
    expect((chips.querySelector('img') as HTMLImageElement).src).toBe('blob:thumb-1');
    expect(chips.textContent).toContain('shot.png');
    expect(chips.textContent).toContain('2.0 kB');
    expect(chips.textContent).toContain('notes.md');
    fireEvent.click(screen.getByRole('button', { name: 'Remove shot.png' }));
    expect(screen.queryByText('shot.png')).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:thumb-1');
  });

  it('refuses a file of another kind, a file too big and a seventh file, saying why', () => {
    render(<Composer {...props} onSend={vi.fn(async () => {})} upload={vi.fn(async () => 'u')} />);
    pick([new File(['%PDF'], 'spec.pdf', { type: 'application/pdf' })]);
    expect(screen.getByRole('alert').textContent).toMatch(/spec.pdf: attach images/);
    pick([png('huge.png', 9 * 1024 * 1024)]);
    expect(screen.getByRole('alert').textContent).toMatch(/huge.png is larger than 8 MB/);
    pick(Array.from({ length: 7 }, (_, i) => md(`n${i}.md`)));
    expect(screen.getByRole('alert').textContent).toMatch(/at most 6 files/);
    expect(screen.getByRole('list', { name: 'Attached files' }).querySelectorAll('li')).toHaveLength(6);
  });

  it('a screenshot pasted into the box becomes a chip; pasted text stays text', () => {
    render(<Composer {...props} onSend={vi.fn(async () => {})} upload={vi.fn(async () => 'u')} />);
    fireEvent.paste(box(), { clipboardData: { files: [new File([new Uint8Array(4)], 'image.png', { type: 'image/png' })], getData: () => '' } });
    expect(screen.getByRole('list', { name: 'Attached files' }).textContent).toContain('image.png');
    fireEvent.paste(box(), { clipboardData: { files: [], getData: () => 'hello' } });
    expect(screen.getByRole('list', { name: 'Attached files' }).querySelectorAll('li')).toHaveLength(1);
  });

  it('a file dropped on the box becomes a chip', () => {
    render(<Composer {...props} onSend={vi.fn(async () => {})} upload={vi.fn(async () => 'u')} />);
    const target = box().closest('[data-dropzone]')!;
    fireEvent.dragOver(target, { dataTransfer: { types: ['Files'], files: [] } });
    fireEvent.drop(target, { dataTransfer: { types: ['Files'], files: [md('dropped.md')] } });
    expect(screen.getByRole('list', { name: 'Attached files' }).textContent).toContain('dropped.md');
  });

  it('sending uploads the files first, in order, then sends the text with their ids, and clears the box', async () => {
    const order: string[] = [];
    const upload = vi.fn(async (f: File) => { order.push(`upload ${f.name}`); return `id-${f.name}`; });
    const onSend = vi.fn(async () => { order.push('send'); });
    render(<Composer {...props} onSend={onSend} upload={upload} />);
    pick([png(), md()]);
    fireEvent.change(box(), { target: { value: 'like this' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('like this', ['id-shot.png', 'id-notes.md']));
    expect(order).toEqual(['upload shot.png', 'upload notes.md', 'send']);
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Attached files' })).toBeNull());
    expect(box().value).toBe('');
  });

  it('files alone can be sent as a message or an Ask, but Send changes to Fix needs text', async () => {
    const onSend = vi.fn(async () => {});
    render(<Composer {...props} onSend={onSend} onContinue={vi.fn(async () => {})} upload={vi.fn(async () => 'u1')} />);
    pick([png()]);
    expect((screen.getByRole('button', { name: 'Send changes to Fix' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('', ['u1']));
  });

  it('send back to fix and continue carry the ids', async () => {
    const onSendBackToFix = vi.fn(async () => {});
    render(<Composer {...props} onSend={vi.fn(async () => {})} onSendBackToFix={onSendBackToFix} upload={vi.fn(async () => 'u9')} />);
    pick([md()]);
    fireEvent.click(screen.getByRole('button', { name: 'Send back to fix' }));
    await waitFor(() => expect(onSendBackToFix).toHaveBeenCalledWith('', ['u9']));
  });

  it('a failed upload or send keeps the text and the chips; a retry does not upload a sent file twice', async () => {
    let fail = true;
    const upload = vi.fn(async (f: File) => { if (f.name === 'notes.md' && fail) throw new Error('attachment_type: notes.md is not a text file'); return `id-${f.name}`; });
    const onSend = vi.fn(async () => {});
    render(<Composer {...props} onSend={onSend} upload={upload} />);
    pick([png(), md()]);
    fireEvent.change(box(), { target: { value: 'see' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/notes.md is not a text file/));
    expect(onSend).not.toHaveBeenCalled();
    expect(box().value).toBe('see');
    expect(screen.getByRole('list', { name: 'Attached files' }).querySelectorAll('li')).toHaveLength(2);
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('see', ['id-shot.png', 'id-notes.md']));
    expect(upload.mock.calls.map(c => (c[0] as File).name)).toEqual(['shot.png', 'notes.md', 'notes.md']);
  });

  it('a refused command keeps the text and the chips', async () => {
    const onSend = vi.fn(async () => { throw new Error('upload_not_found'); });
    render(<Composer {...props} onSend={onSend} upload={vi.fn(async () => 'u')} />);
    pick([md()]);
    fireEvent.change(box(), { target: { value: 'see' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(onSend).toHaveBeenCalled());
    expect(box().value).toBe('see');
    expect(screen.getByRole('list', { name: 'Attached files' })).toBeTruthy();
  });
});

describe('Composer voice input', () => {
  const mic = () => screen.getByRole('button', { name: /voice input/ }) as HTMLButtonElement;
  const text = () => screen.getByRole('textbox', { name: 'Message the agent' }) as HTMLTextAreaElement;

  it('the mic starts and stops listening, in the browser language, continuously with interim results', () => {
    installFakeSpeech();
    render(<Composer {...props} onSend={vi.fn(async () => {})} />);
    expect(mic().getAttribute('aria-label')).toBe('Start voice input');
    expect(mic().getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(mic());
    const rec = FakeRecognition.last;
    expect(rec.started).toBe(true);
    expect(rec.continuous).toBe(true);
    expect(rec.interimResults).toBe(true);
    expect(rec.lang).toBe(navigator.language);
    expect(mic().getAttribute('aria-label')).toBe('Stop voice input');
    expect(mic().getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(mic());
    expect(rec.stopped).toBe(true);
    expect(mic().getAttribute('aria-label')).toBe('Start voice input');
  });

  it('final text goes in at the cursor, keeping what was typed, with spaces between words', () => {
    installFakeSpeech();
    render(<Composer {...props} onSend={vi.fn(async () => {})} />);
    fireEvent.change(text(), { target: { value: 'fix the button' } });
    text().setSelectionRange(7, 7);
    fireEvent.click(mic());
    FakeRecognition.last.hear({ final: ['login'] });
    expect(text().value).toBe('fix the login button');
    FakeRecognition.last.hear({ final: ['submit'] });
    expect(text().value).toBe('fix the login submit button');
  });

  it('interim text shows greyed under the box until it is final', () => {
    installFakeSpeech();
    render(<Composer {...props} onSend={vi.fn(async () => {})} />);
    fireEvent.click(mic());
    FakeRecognition.last.hear({ interim: 'rename the' });
    expect(screen.getByLabelText('Heard so far').textContent).toBe('rename the');
    expect(text().value).toBe('');
    FakeRecognition.last.hear({ final: ['rename the field'] });
    expect(screen.queryByLabelText('Heard so far')).toBeNull();
    expect(text().value).toBe('rename the field');
  });

  it('without speech recognition the mic is disabled and says why', () => {
    installFakeSpeech({ api: false });
    render(<Composer {...props} onSend={vi.fn(async () => {})} />);
    expect(mic().disabled).toBe(true);
    expect(mic().title).toBe('This browser has no speech recognition; use Chrome, Edge or Safari');
  });

  it('outside a secure context the mic is disabled and says why', () => {
    installFakeSpeech({ secure: false });
    render(<Composer {...props} onSend={vi.fn(async () => {})} />);
    expect(mic().disabled).toBe(true);
    expect(mic().title).toBe('The microphone works only on localhost or HTTPS');
  });

  it('a refused microphone permission stops listening and disables the mic with the reason', () => {
    installFakeSpeech();
    render(<Composer {...props} onSend={vi.fn(async () => {})} />);
    fireEvent.click(mic());
    FakeRecognition.last.fail('not-allowed');
    expect(mic().disabled).toBe(true);
    expect(mic().getAttribute('aria-pressed')).toBe('false');
    expect(mic().title).toBe('Microphone permission was refused');
  });

  it('Escape stops listening', () => {
    installFakeSpeech();
    render(<Composer {...props} onSend={vi.fn(async () => {})} />);
    fireEvent.click(mic());
    fireEvent.keyDown(text(), { key: 'Escape' });
    expect(FakeRecognition.last.stopped).toBe(true);
    expect(mic().getAttribute('aria-pressed')).toBe('false');
  });

  it('sending stops listening first', async () => {
    installFakeSpeech();
    const onSend = vi.fn(async () => {});
    render(<Composer {...props} onSend={onSend} />);
    fireEvent.click(mic());
    FakeRecognition.last.hear({ final: ['ship it'] });
    fireEvent.keyDown(text(), { key: 'Enter' });
    await waitFor(() => expect(onSend).toHaveBeenCalledWith('ship it'));
    expect(FakeRecognition.last.aborted).toBe(true);
    expect(mic().getAttribute('aria-pressed')).toBe('false');
  });

  it('stops listening when the box goes away', () => {
    installFakeSpeech();
    render(<Composer {...props} onSend={vi.fn(async () => {})} />);
    fireEvent.click(mic());
    cleanup();
    expect(FakeRecognition.last.aborted).toBe(true);
  });
});

describe('Edit first from the chat (plan 46)', () => {
  it('puts the offered line in the box, ready for Send back to fix', async () => {
    const onSendBackToFix = vi.fn(async () => {});
    const { rerender } = render(<Composer {...props} onSend={vi.fn(async () => {})} onSendBackToFix={onSendBackToFix} />);
    rerender(<Composer {...props} onSend={vi.fn(async () => {})} onSendBackToFix={onSendBackToFix} draft={{ text: 'Rename the column', n: 1 }} />);
    const box = screen.getByRole('textbox', { name: 'Message the agent' }) as HTMLTextAreaElement;
    expect(box.value).toBe('Rename the column');
    fireEvent.click(screen.getByRole('button', { name: 'Send back to fix' }));
    await waitFor(() => expect(onSendBackToFix).toHaveBeenCalledWith('Rename the column'));
  });
});
