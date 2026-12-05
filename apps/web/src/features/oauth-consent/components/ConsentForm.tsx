import { Button } from '@credalent/ui';

// The consent step of Credalent's authorization server (AIV-P1-224). No artboard: it sits in the SignIn artboard's
// shell (AuthPage) with that page's type, 48 px buttons and one primary action. Deviation: no artboard exists for the
// consent page itself, so its body follows the ticket's text and ADR-021's limits. Deviation (AIV-P1-262): "Use
// another account" sits in the "Signed in as" line as an underlined text button, the sign-in page's "Forgot password?"
// pattern, not as a second large button beside Allow: it belongs to the account it changes, and Allow stays the one
// primary action.

type ConsentFormProps = {
  /** The checked authorize request, posted back so the action checks it again. */
  fields: Readonly<Record<string, string>>;
  action: (form: FormData) => Promise<void>;
  /** Ends this session and signs in again for the same request ("Use another account"). */
  switchAccount: (form: FormData) => Promise<void>;
  labels: {
    signedInAs: string;
    useAnother: string;
    canTitle: string;
    can: readonly string[];
    cannotTitle: string;
    cannot: readonly string[];
    region: string;
    allow: string;
    cancel: string;
  };
};

function List({ id, title, items }: { id: string; title: string; items: readonly string[] }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h2 id={id} className="text-[16px] leading-6 font-semibold">
        {title}
      </h2>
      <ul className="flex list-disc flex-col gap-1.5 ps-5 text-[15px] leading-6 text-text-2">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

const SWITCH_FORM = 'consent-switch-account';

function Fields({ fields }: { fields: Readonly<Record<string, string>> }) {
  return Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />);
}

export function ConsentForm({ fields, action, switchAccount, labels: l }: ConsentFormProps) {
  return (
    <>
      <form action={action} className="flex flex-col gap-6">
        <Fields fields={fields} />
        {/* Which account the client will act as, so a session left in this browser is never granted unseen. */}
        <p className="flex flex-wrap items-center gap-x-2 text-[15px] leading-6 text-text">
          {l.signedInAs}
          <button
            type="submit"
            form={SWITCH_FORM}
            className="inline-flex min-h-11 cursor-pointer items-center underline decoration-1 underline-offset-3 hover:text-brand-hover"
          >
            {l.useAnother}
          </button>
        </p>
        <List id="consent-can" title={l.canTitle} items={l.can} />
        <List id="consent-cannot" title={l.cannotTitle} items={l.cannot} />
        <p className="text-[14px] leading-5 text-text-2">{l.region}</p>
        <div className="flex flex-wrap gap-3">
          <Button type="submit" name="decision" value="allow" variant="primary" size="large">
            {l.allow}
          </Button>
          <Button type="submit" name="decision" value="deny" size="large">
            {l.cancel}
          </Button>
        </div>
      </form>
      {/* Its own form, as forms do not nest: the "Use another account" button above submits it through `form`. */}
      <form id={SWITCH_FORM} action={switchAccount} hidden>
        <Fields fields={fields} />
      </form>
    </>
  );
}
