'use client';

import { useTranslations } from '@credalent/i18n/react';
import { Card, EvidenceHighlight } from '@credalent/ui';
import { useRef, type MouseEvent } from 'react';
import type { DuplicateView } from '../domain/duplicates.ts';
import type { EvidenceCard, SourceChip, SourceNoteView } from '../domain/evidenceCards.ts';
import { competencyAnchor, evidenceAnchor } from '../domain/profile.ts';
import { DuplicateNotes, ResolveDialog } from './DuplicateNotes.tsx';
import { icon } from './icon.tsx';
import { LimitLine, Standing } from './Standing.tsx';

// AIV-P1-045: "Competency by competency" of the Candidate artboard (docs/01-design/artboards/Candidate.dc.html): the
// heading and intro, then one row per competency, heaviest first: name and weight, strength, provenance tag, the cited
// text highlighted, source chips and the "Limit:" line.
// Deviations, each for a rule, the data or a later ticket:
// - the body is each cited item's excerpt on its own line, highlighted whole, not a sentence with phrases highlighted
//   inside it: the evidence contract holds the exact words a score rests on (AIV-P1-024), and nothing writes a
//   sentence around them;
// - a competency the assessment cites nothing for says "No evidence is cited for this competency yet.", with no
//   strength or tag: the artboard draws no such row (AGENTS.md 1.6: a gap to close, never a reason to reject);
// - only an item behind the proven level is highlighted. The artboard highlights "cut cost per request by 40%" on a row
//   that rests on a claim; here a claim is never highlighted, whatever its strength (AGENTS.md 1.6);
// - an item whose strength or provenance differs from the row's (the strongest proven item's) carries its own
//   strength and tag beside it, which the artboard, with one item a row, does not draw: no item borrows a stronger
//   label;
// - a claim shows its stored strength on the shared StrengthMeter, the label Compare shows for the same line, with
//   "Claim, not yet shown in work" as neutral text, not the artboard's warning-coloured pill, which read as a failed
//   check (AIV-P1-165 §10, §11). The row still says it is a claim and that it counts zero (AGENTS.md 1.6);
// - a row states its limit once: a claim-only row the one claim line, any other row its cited items' limits on one
//   line, where the artboard and the ticket drew one "Limit:" line per limit (AIV-P1-165 §11);
// - "Awaiting live defence" (the ticket's Gherkin and the artboard) reads "To check in interview": the catalogue's one
//   label for that provenance (`evidence.provenance`), shared with the rubric and the gallery;
// - "checked 12 Nov" (Gherkin and artboard) carries the year, "checked 12 Nov 2026": the catalogue's one short date
//   format;
// - "Commit history, checked …" is text where the artboard draws a link: a check has no page of its own to open;
// - AIV-P1-043's "Cited reasons link to evidence" names the "Retrieval and evaluation" card; the phrase scrolls to the
//   first card that cites its item, since one item can back two competencies and the citation names only the item;
// - a source with no address and no uploaded file (a reference call, interview notes) is text, not a link: there is
//   nothing to open. A source backed by an uploaded file is a link for admins and recruiters only, and only where a
//   storage account is configured; a hiring owner or interviewer reads its name (AGENTS.md 1.9);
// - "Unusual content in this source" notes are listed under the rows, each with its quoted excerpt and citation: the
//   ticket's deliverable, which the artboard does not draw. Neutral ink, no highlighter, no action. Text hidden in the
//   file is one line per source with a count and no excerpt, so a layout quirk never reads as an accusation (AIV-P1-165);
// - the section is full width, not beside a right column: "Needs live verification" sits under it (AIV-P1-113), and
//   then "Interview history and score changes" and "Across your roles" (AIV-P1-046);
// - the padding is the shared Card's 16 px, not 20 px, and a competency name is the 16 px card size, not 15 px:
//   @credalent/ui and the tokens have neither;
// - AIV-P1-118: a repository Credalent read from the GitHub profile a CV links reads "github.com/…/rag-notebook · from
//   the GitHub profile in the CV": the artboard draws no such chip (AIV-P1-112 added those reads). The suffix is plain
//   ink in the sans face, inside the link and not underlined; the path stays mono and underlined as drawn;
// - "Also submitted by another applicant" (AIV-P1-133, DuplicateNotes) sits under the source chips of a card that
//   cites a flagged source, for admins and recruiters: the artboard draws no such note.
// - AIV-P1-251: a CV role reads with its dates after it ("Test Automation Lead · Mar 2022 – Present"), each its own
//   excerpt, marked like the role (a claim stays plain), and each page among the source chips: the artboard draws no role.

const linkIcon = icon(
  <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
);
const noteIcon = icon(
  <>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 11v5M12 8h.01" />
  </>,
);

function Chip({ chip }: { chip: SourceChip }) {
  const t = useTranslations('candidateProfile');
  const via = useTranslations('evidence.sourceVia');
  if (chip.kind === 'check') return <>{t('checked', { method: chip.method, at: chip.at })}</>;
  if (chip.kind === 'text') return <>{chip.text}</>;
  // From the closed catalogue only: a `via` with no message shows no suffix, never its raw value.
  const from = chip.kind === 'link' && chip.via && via.has(chip.via) ? via(chip.via) : null;
  return (
    <a
      // A file opens through the route that issues its 5-minute link and audits the access; the id is opaque.
      href={chip.kind === 'link' ? chip.url : `/api/files/${chip.fileId}/link`}
      target="_blank"
      rel="noopener noreferrer"
      className="hover:text-text"
    >
      <span className="underline underline-offset-2">{chip.text}</span>
      {/* Provenance in plain ink, inside the link so it is part of its name; never the highlighter (AGENTS.md 4). */}
      {from && <span className="font-sans">{` · ${from}`}</span>}
      <span className="sr-only"> {t('newTab')}</span>
    </a>
  );
}

export function EvidenceCards({
  cards,
  notes,
  resolve,
}: {
  cards: EvidenceCard[];
  notes: SourceNoteView[];
  /** "Resolve" on a duplicate note; absent, the notes offer no action. */
  resolve?: DuplicateView | undefined;
}) {
  const t = useTranslations();
  // The dialog has no trigger, so focus goes back by hand to the "Resolve" button that opened it.
  const opener = useRef<HTMLElement | null>(null);
  const onResolve =
    resolve &&
    ((flagId: string, event: MouseEvent<HTMLElement>) => {
      opener.current = event.currentTarget;
      resolve.onOpenChange(flagId, true);
    });
  const returnFocus = (event: Event) => {
    if (!opener.current?.isConnected) return;
    event.preventDefault();
    opener.current.focus();
  };
  const cited = (text: string, id: string, highlighted: boolean) =>
    highlighted ? (
      <EvidenceHighlight
        text={text}
        citations={[{ start: 0, end: text.length, sourceId: id }]}
        markLabel={t('candidateProfile.markLabel')}
      />
    ) : (
      text
    );
  // An item backing two competencies is drawn on both rows; only the first carries the id a cited phrase scrolls to.
  const anchored = new Map(cards.toReversed().flatMap((card) => card.items.map((i) => [i.id, card.competencyId])));
  return (
    <Card>
      <section aria-labelledby="evidence" className="flex flex-col">
        <div className="flex flex-col gap-0.5 pb-3.5">
          <h2 id="evidence" tabIndex={-1} className="scroll-mt-6 font-display text-section text-text">
            {t('candidateProfile.evidenceTitle')}
          </h2>
          <p className="text-meta text-text-2">{t('candidateProfile.evidenceIntro')}</p>
        </div>
        {cards.map((card) => (
          <article
            key={card.competencyId}
            aria-labelledby={competencyAnchor(card.competencyId)}
            className="-mx-4 flex flex-col gap-2.5 border-t border-border px-4 py-4.5 last:pb-0.5"
          >
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <h3
                id={competencyAnchor(card.competencyId)}
                tabIndex={-1}
                className="flex-[1_1_200px] scroll-mt-6 text-card text-text"
              >
                {card.name}{' '}
                <span className="text-meta font-normal text-text-2 tabular-nums">
                  {t('candidateProfile.weight', { weight: card.weightPercent })}
                </span>
              </h3>
              {card.lead && <Standing {...card.lead} />}
            </div>
            {card.items.length === 0 ? (
              <p className="text-body text-text-2">{t('candidateProfile.noEvidence')}</p>
            ) : (
              <ul className="flex max-w-[72ch] flex-col gap-1.5 text-body text-text">
                {card.items.map((item) => (
                  <li
                    key={item.id}
                    id={anchored.get(item.id) === card.competencyId ? evidenceAnchor(item.id) : undefined}
                    className="flex scroll-mt-6 flex-wrap items-center gap-x-3 gap-y-1"
                  >
                    {/* SAFETY: the highlighter marks only what the proven level rests on; a claim stays plain (AGENTS.md 1.6). */}
                    <span>
                      {cited(item.excerpt, item.id, item.highlighted)}
                      {item.date && (
                        <>
                          {' · '}
                          {cited(item.date, item.id, item.highlighted)}
                        </>
                      )}
                    </span>
                    {/* SAFETY: an item weaker than the row's lead says so itself; it never reads under the lead's tag. */}
                    {item.own && <Standing {...item.own} under={card.lead} />}
                  </li>
                ))}
              </ul>
            )}
            {card.sources.length > 0 && (
              <ul
                aria-label={t('candidateProfile.sources')}
                className="flex flex-wrap gap-x-4.5 gap-y-1.5 font-mono text-meta text-text-2"
              >
                {card.sources.map((chip) => (
                  <li key={chip.key} className="inline-flex items-center gap-1.5">
                    {linkIcon}
                    <span>
                      <Chip chip={chip} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {card.duplicates && <DuplicateNotes notes={card.duplicates} onResolve={onResolve} />}
            <LimitLine card={card} />
          </article>
        ))}
        {notes.length > 0 && (
          <ul className="-mx-4 flex flex-col gap-3 border-t border-border px-4 pt-4.5 pb-0.5">
            {notes.map((note) => (
              // Neutral ink with an icon and the words: a note is not a warning and changes no score (AGENTS.md 1.5).
              <li key={note.key} className="flex flex-col gap-1 text-body text-text">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  {noteIcon}
                  {t('evidence.unusualContent.title')}
                </span>
                {note.hidden ? (
                  <p className="font-mono text-meta text-text-2">
                    {t('candidateProfile.noteHidden', { citation: note.citation, count: note.hidden })}
                  </p>
                ) : (
                  <figure className="flex flex-col gap-1">
                    <blockquote className="max-w-[72ch] border-s-2 border-border-strong ps-3">
                      {note.excerpt}
                    </blockquote>
                    <figcaption className="font-mono text-meta text-text-2">{note.citation}</figcaption>
                  </figure>
                )}
              </li>
            ))}
          </ul>
        )}
        {/* One dialog for the view: a flag on two cards opens it once (AIV-P1-133). */}
        {resolve && <ResolveDialog view={resolve} onCloseAutoFocus={returnFocus} />}
      </section>
    </Card>
  );
}
