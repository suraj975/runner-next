import { COLOR_THEMES, useColorTheme, useTheme, type ColorTheme, type ThemePref } from '../lib/theme';
import { DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem } from './shadcn/dropdown-menu';

const MODES: Array<{ id: ThemePref; label: string }> = [{ id: 'system', label: 'System' }, { id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }];

const heading = 'text-[11px] font-semibold tracking-[0.06em] text-ink-500 uppercase';
const modeClass = (on: boolean) => `rounded-md font-medium ${on ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-600'}`;
const colorClass = (on: boolean) => `flex items-center gap-2 rounded-lg border text-[13px] ${on ? 'border-brand font-semibold text-ink-900 ring-1 ring-brand' : 'border-ink-200 text-ink-700'}`;

function Swatch({ colors: [tint, action] }: { colors: readonly [string, string] }) {
  return <span aria-hidden className="size-4 shrink-0 rounded-full border border-ink-300" style={{ background: `linear-gradient(90deg, ${tint} 50%, ${action} 50%)` }} />;
}

/** The theme choice in a phone's drawer. */
export function ThemePicker() {
  const [mode, setMode] = useTheme();
  const [color, setColor] = useColorTheme();
  return (
    <section aria-label="Theme" className="space-y-2">
      <h3 className={heading}>Theme</h3>
      <div role="radiogroup" aria-label="Light or dark" className="grid grid-cols-3 gap-1 rounded-lg bg-ink-100 p-1">
        {MODES.map(m => (
          <button key={m.id} type="button" role="radio" aria-checked={mode === m.id} onClick={() => setMode(m.id)} className={`h-9 text-[13px] ${modeClass(mode === m.id)}`}>{m.label}</button>
        ))}
      </div>
      <div role="radiogroup" aria-label="Colour" className="grid grid-cols-2 gap-2">
        {COLOR_THEMES.map(c => (
          <button key={c.id} type="button" role="radio" aria-checked={color === c.id} onClick={() => setColor(c.id)} className={`h-11 px-3 ${colorClass(color === c.id)}`}><Swatch colors={c.swatch} />{c.label}</button>
        ))}
      </div>
    </section>
  );
}

/** The same choice inside the account menu, which stays open so colours can be compared. */
export function ThemeMenu() {
  const [mode, setMode] = useTheme();
  const [color, setColor] = useColorTheme();
  const stay = (e: Event) => e.preventDefault();
  // The item's own dot gives way to the highlighted choice.
  const item = 'cursor-pointer focus-visible:ring-2 focus-visible:ring-brand [&>span:first-child]:hidden';
  return (
    <>
      <DropdownMenuLabel className={heading}>Theme</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={mode} onValueChange={v => setMode(v as ThemePref)} aria-label="Light or dark" className="mx-1 grid grid-cols-3 gap-1 rounded-lg bg-ink-100 p-1">
        {MODES.map(m => <DropdownMenuRadioItem key={m.id} value={m.id} onSelect={stay} className={`${item} justify-center px-2 py-1 text-[13px] ${modeClass(mode === m.id)} ${mode === m.id ? 'focus:bg-white' : 'focus:bg-ink-200'}`}>{m.label}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
      <DropdownMenuRadioGroup value={color} onValueChange={v => setColor(v as ColorTheme)} aria-label="Colour" className="mx-1 my-2 grid grid-cols-2 gap-1.5">
        {COLOR_THEMES.map(c => <DropdownMenuRadioItem key={c.id} value={c.id} onSelect={stay} className={`${item} px-2.5 py-1.5 ${colorClass(color === c.id)}`}><Swatch colors={c.swatch} />{c.label}</DropdownMenuRadioItem>)}
      </DropdownMenuRadioGroup>
    </>
  );
}
