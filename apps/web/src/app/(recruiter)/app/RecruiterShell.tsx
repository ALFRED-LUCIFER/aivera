'use client';

import { IntlProvider } from '@credalent/i18n/react';
import type { ComponentProps } from 'react';
import { AppShell, type AppShellProps } from '@/features/shell/components/AppShell.tsx';
import type { Theme } from '@/features/shell/domain/shell.ts';
import { useShellController } from '@/features/shell/hooks/useShellController.ts';
import { SearchPalette } from '@/features/search/components/SearchPalette.tsx';
import { useSearchController } from '@/features/search/hooks/useSearchController.ts';
import { signOut } from '@/features/sign-in/services/signOut.ts';
import { AssistantPanel } from '@/features/assistant/components/AssistantPanel.tsx';
import { useAssistantController } from '@/features/assistant/hooks/useAssistantController.ts';

type Props = Pick<AppShellProps, 'member' | 'screens' | 'counts' | 'clients' | 'workspaces' | 'children'> & {
  intl: Omit<ComponentProps<typeof IntlProvider>, 'children'>;
  theme: Theme;
};

export function RecruiterShell({ intl, theme, ...props }: Props) {
  const controller = useShellController(theme);
  const search = useSearchController();
  const assistant = useAssistantController();
  return (
    <IntlProvider {...intl}>
      <AppShell
        {...props}
        {...controller}
        signOutAction={signOut}
        search={<SearchPalette view={search} />}
        // AIV-P2-029: admins and recruiters ask; the server refuses anyone else (assistant.ask).
        assistant={props.member.capabilities.includes('recruiter') ? <AssistantPanel view={assistant} /> : null}
      />
    </IntlProvider>
  );
}
