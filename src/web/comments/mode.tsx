// What an edit on the diagram does: written to the file (edit), kept as a
// suggestion for the agent (suggest), or not possible (view).

import { EyeIcon, FileDiffIcon, PencilIcon } from '@primer/octicons-react';
import { ActionList, ActionMenu } from '@primer/react';
import { createContext, type ReactNode, useContext } from 'react';
import { t } from '../i18n';

export type Mode = 'edit' | 'suggest' | 'view';

const MODES = [
  { mode: 'edit', icon: PencilIcon, label: 'mode.edit', hint: 'mode.editHint' },
  { mode: 'suggest', icon: FileDiffIcon, label: 'mode.suggest', hint: 'mode.suggestHint' },
  { mode: 'view', icon: EyeIcon, label: 'mode.view', hint: 'mode.viewHint' },
] as const;

const KEY = 'dbdialog.mode';

export function storedMode(): Mode {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'suggest' || v === 'view' ? v : 'edit';
  } catch {
    return 'edit';
  }
}

export function storeMode(mode: Mode): void {
  try {
    localStorage.setItem(KEY, mode);
  } catch {
    // Not remembered; it still applies to this page.
  }
}

export function ModeMenu(props: { mode: Mode; onChange: (mode: Mode) => void }) {
  const now = MODES.find((m) => m.mode === props.mode) ?? MODES[0];
  return (
    <ActionMenu>
      <ActionMenu.Button
        size="small"
        leadingVisual={now.icon}
        aria-label={`${t('mode.label')}: ${t(now.label)}`}
      >
        {t(now.label)}
      </ActionMenu.Button>
      <ActionMenu.Overlay width="medium" align="end">
        <ActionList selectionVariant="single">
          {MODES.map((m) => (
            <ActionList.Item
              key={m.mode}
              selected={m.mode === props.mode}
              onSelect={() => props.onChange(m.mode)}
            >
              <ActionList.LeadingVisual>
                <m.icon />
              </ActionList.LeadingVisual>
              {t(m.label)}
              <ActionList.Description variant="block">{t(m.hint)}</ActionList.Description>
            </ActionList.Item>
          ))}
        </ActionList>
      </ActionMenu.Overlay>
    </ActionMenu>
  );
}

/** True in the view mode: the sidebar shows its values without a way to change them. */
export const ReadOnly = createContext(false);

/** What only makes sense when the diagram can be edited or commented on. */
export function EditOnly({ children }: { children: ReactNode }) {
  return useContext(ReadOnly) ? null : children;
}
