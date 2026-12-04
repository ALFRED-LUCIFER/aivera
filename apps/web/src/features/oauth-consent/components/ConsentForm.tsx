import { Button } from '@credalent/ui';

// The consent step of Credalent's authorization server (AIV-P1-224). No artboard: it sits in the SignIn artboard's
// shell (AuthPage) with that page's type, 48 px buttons and one primary action. Deviation: no artboard exists for the
// consent page itself, so its body follows the ticket's text and ADR-021's limits.

type ConsentFormProps = {
  /** The checked authorize request, posted back so the action checks it again. */
  fields: Readonly<Record<string, string>>;
  action: (form: FormData) => Promise<void>;
  labels: {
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

export function ConsentForm({ fields, action, labels: l }: ConsentFormProps) {
  return (
    <form action={action} className="flex flex-col gap-6">
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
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
  );
}
