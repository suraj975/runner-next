import { useEffect, useState } from 'react';
import { api } from './api';
import type { SettingsAttention } from './settings-sections';

const none = () => null;

/** Read again on every page change, so a lesson kept or an agent signed in shows in the menu soon after. */
export function useSettingsAttention(signedIn: boolean, page: unknown): SettingsAttention {
  const [attention, setAttention] = useState<SettingsAttention>({});
  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    void Promise.all([api.runners().catch(none), api.codex().catch(none), api.lessons({ state: 'proposed' }).catch(none)]).then(([runners, codex, lessons]) => {
      if (!live) return;
      const signedOut = !!runners?.length && !runners.some(r => Object.values(r.agents).some(a => a?.signedIn));
      const models = signedOut ? 'no agent is signed in' : codex?.runners.some(r => r.old) ? 'Codex is old' : null;
      const waiting = lessons?.length ?? 0;
      setAttention({ ...(models ? { models } : {}), ...(waiting ? { skills: `${waiting} ${waiting === 1 ? 'lesson' : 'lessons'} to read` } : {}) });
    });
    return () => { live = false; };
  }, [signedIn, page]);
  return attention;
}
