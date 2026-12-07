import { useState } from 'react';
import { api } from '../lib/api';
import { Button, ErrorText } from './ui';

/** A one-time link that signs another device (a phone) in as you, so nobody types a token. */
export function AnotherDevice({ origin }: { origin: string }) {
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const make = () => api.signInCode()
    .then(code => { setLink(`${origin}/#/sign-in?code=${encodeURIComponent(code)}`); setError(null); })
    .catch(e => setError(String((e as Error).message ?? e)));
  const local = /\/\/(localhost|127\.0\.0\.1)(:|$)/.test(origin);
  return (
    <div className="space-y-2.5">
      <Button onClick={make}>Make a sign-in link</Button>
      <ErrorText error={error} />
      {link && <>
        <p className="break-all rounded-md bg-ink-50 px-2.5 py-2 font-mono text-xs text-ink-900">{link}</p>
        <p className="text-xs text-ink-500">Open it on the other device. It works once, for ten minutes, and signs that device in as you.
          {local && " On a phone, replace localhost with this computer's address on your network."}</p>
      </>}
    </div>
  );
}
