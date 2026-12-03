'use client';

// AIV-P2-090: the page behind "Ask us to delete your data" in a candidate's email. No artboard draws it; it follows the
// upload portal's public page (Portal.dc.html): the Credalent mark, one heading, one paragraph and one primary button.
// Opening it records nothing; the button records the request once.
import { useTranslations } from '@credalent/i18n/react';
import { Button, SuccessBanner } from '@credalent/ui';
import Image from 'next/image';
import type { ReactNode } from 'react';
import type { DeleteDataModel } from '../domain/deleteData.ts';

function Frame({ children }: { children: ReactNode }) {
  const t = useTranslations();
  return (
    <div className="flex min-h-screen flex-col bg-bg text-text">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex w-full max-w-[760px] items-center gap-2.5 px-[clamp(16px,4vw,32px)] py-3.5 font-display text-[18px] font-bold">
          <Image
            src="/brand/credalent-mark.png"
            alt=""
            width={34}
            height={34}
            className="rounded-[9px] ring-1 ring-border-strong"
          />
          {t('shell.wordmark')}
        </div>
      </header>
      <main className="mx-auto flex w-full max-w-[760px] flex-col gap-4 px-[clamp(16px,4vw,32px)] py-10">
        {children}
      </main>
    </div>
  );
}

const heading = 'font-display text-[clamp(28px,4vw,36px)] leading-[1.15] font-bold tracking-[-0.02em] text-balance';

/** A link that is malformed or changed: nothing is recorded, and nothing says whose it was. */
export function DeleteLinkInvalid() {
  const t = useTranslations('deleteData');
  return (
    <Frame>
      <h1 className={heading}>{t('title')}</h1>
      <p role="alert" className="max-w-[62ch] text-[16px] leading-6 text-text-2">
        {t('invalid')}
      </p>
    </Frame>
  );
}

export function DeleteDataPage({ model }: { model: DeleteDataModel }) {
  const t = useTranslations('deleteData');
  const asked = model.result === 'recorded' || model.result === 'already';
  return (
    <Frame>
      <h1 className={heading}>{t('title')}</h1>
      <p className="max-w-[62ch] text-[16px] leading-6 text-text-2">{t('body')}</p>
      <SuccessBanner>{asked && t(model.result === 'recorded' ? 'recorded' : 'already')}</SuccessBanner>
      {model.result && !asked && (
        <p role="alert" className="text-meta font-semibold text-err-text">
          {t(model.result)}
        </p>
      )}
      {!asked && (
        <Button
          variant="primary"
          size="large"
          className="self-start"
          aria-busy={model.pending || undefined}
          onClick={model.onRequest}
        >
          {model.pending ? t('asking') : t('ask')}
        </Button>
      )}
    </Frame>
  );
}
