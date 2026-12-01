import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { WaitlistForm } from './WaitlistForm';
import { SignalExplorer } from './SignalExplorer';
import { FIREWALL } from '../data/campaign';
import { ALL_CAMPAIGNS } from '../data/campaigns';

// Counted from the campaign data the API serves (its seed is built from these files),
// so the page and the API cannot disagree: phrases are unique measured terms, keyed as
// the API keys them. Pending terms are not counted: they carry no number.
const MEASURED_CAMPAIGNS = ALL_CAMPAIGNS.filter((c) => c.signalBasis === 'measured');
const slugOf = (term: string) => term.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const MEASURED_PHRASES = new Set(
  MEASURED_CAMPAIGNS.flatMap((c) =>
    c.terms.filter((t) => t.measurement.status === 'measured').map((t) => slugOf(t.term)),
  ),
).size;

const DOCS_URL = 'https://api.contextive.info/docs';

const WHO_ITS_FOR = [
  ['Comms & public affairs', 'See whether your framing is gaining ground in coverage against the opposing one, with dates.'],
  ['Brand & trend intelligence', 'See when a term crossed from niche to mainstream, and how fast it is still moving.'],
  ['Newsrooms & researchers', 'A measured, citable read on which language is moving, and when it moved.'],
];

// Only what the API answers today. Each line is checked against the live service.
const ENDPOINTS: [string, string][] = [
  [
    'GET /v1/terms/{phrase}',
    'A measured phrase: its change over the last 90 and 30 days, its dated turning points, its rank against every other measured phrase, and the date its measurement window ends.',
  ],
  [
    'GET /v1/terms/{phrase}/history',
    'The same phrase’s dated turning points and changes. The day-by-day curve is not served yet, and the response says so rather than drawing one.',
  ],
  ['GET /v1/compare?a=&b=', 'Two measured phrases head to head, with the faster mover named.'],
  ['GET /v1/health', 'The size of the measured catalog, and the method that measured it.'],
];

export function Waitlist() {
  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  return (
    <main className="px-6 lg:px-12 py-12 lg:py-20">
      <div className="max-w-screen-xl mx-auto">
        {/* Hero */}
        <header className="max-w-3xl">
          <div className="flex items-center gap-3">
            <span className="inline-block w-2 h-2 bg-ink rotate-45" />
            <span className="small-caps text-muted">The Contextive API // Early access</span>
          </div>
          <h1 className="font-display font-bold leading-[0.95] tracking-tight text-balance text-[2.75rem] sm:text-[3.5rem] lg:text-[4.5rem] mt-6">
            The signal, as an API.
          </h1>
          <p className="text-base lg:text-lg text-muted max-w-[560px] leading-relaxed text-balance mt-6">
            Look up any of the {MEASURED_PHRASES} phrases we have measured across {MEASURED_CAMPAIGNS.length}{' '}
            campaigns and get back how fast it moved in news coverage: its change over 90 and 30 days, its
            dated turning points, and its rank against the rest. A phrase we have not measured comes back
            &ldquo;pending&rdquo;, never a guessed number. Velocity, not verdict.
          </p>
          <div className="max-w-md space-y-3 mt-8">
            <WaitlistForm
              source="api-waitlist"
              layout="row"
              apiWaitlist
              label="API early access"
              submitLabel="Request early access"
              confirmTitle="Request received"
              confirmBody="We issue early-access keys by hand and email each one. Early access is free."
            />
          </div>
        </header>

        {/* Interactive centerpiece — pick a measured term, see its reading; toggle compare() */}
        <SignalExplorer />

        {/* Who it's for */}
        <section className="mt-16 lg:mt-24">
          <div className="small-caps text-muted mb-6">// Who it's for</div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            {WHO_ITS_FOR.map(([title, body]) => (
              <div key={title} className="space-y-2">
                <div className="font-display font-bold text-lg text-ink">{title}</div>
                <p className="text-sm text-muted leading-relaxed">{body}</p>
              </div>
            ))}
          </div>
        </section>

        {/* What a key answers — the live endpoints, nothing that is not built */}
        <section className="mt-16 lg:mt-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
            <div className="lg:col-span-5 space-y-4">
              <div className="small-caps text-muted">// What a key answers</div>
              <h2 className="font-display font-bold text-2xl sm:text-3xl leading-tight text-balance">
                Four calls, all of them measured.
              </h2>
              <p className="text-muted leading-relaxed">
                Send your key in the <span className="font-mono text-ink">X-API-Key</span> header. Every
                answer carries its source and method, and the date its measurement window ends.
              </p>
              <a
                href={DOCS_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center min-h-[44px] small-caps text-ink underline underline-offset-4 hover:opacity-70"
              >
                Read the API docs →
              </a>
            </div>
            <div className="lg:col-span-7 grid grid-cols-1 gap-px bg-rule border border-rule">
              {ENDPOINTS.map(([call, body]) => (
                <div key={call} className="bg-paper p-5 sm:p-6 space-y-2">
                  <div className="font-mono text-sm text-ink break-words">{call}</div>
                  <p className="text-sm text-muted leading-relaxed">{body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Early access — free, keys by hand; no plan is on sale */}
        <section className="mt-16 lg:mt-24">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-px bg-rule border border-rule">
            <div className="bg-ink text-paper p-6 sm:p-8 space-y-3">
              <div className="small-caps text-paper/60">// Early access</div>
              <div className="font-display font-bold text-3xl tracking-tight">Free</div>
              <p className="text-sm text-paper/85 leading-relaxed">
                Keys are issued by hand, one per person, and each key is rate-limited. Ask with the form
                above and we&rsquo;ll email yours.
              </p>
            </div>
            <div className="bg-paper p-6 sm:p-8 space-y-3">
              <div className="small-caps text-muted">// After early access</div>
              <div className="font-display font-bold text-3xl tracking-tight text-ink">Paid plans, later</div>
              <p className="text-sm text-muted leading-relaxed">
                Their prices will be published here before anything is charged. Early-access users hear
                first.
              </p>
            </div>
          </div>
        </section>

        {/* Honest by design + final CTA */}
        <section className="mt-16 lg:mt-24 border-t border-rule pt-10">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            <div className="lg:col-span-7 space-y-3">
              <div className="small-caps text-muted">// Honest by design</div>
              <p className="text-base text-muted leading-relaxed max-w-2xl">
                The signal is drawn from the full text of news coverage. Every reading carries the date its
                measurement window ends and the method that produced it. It is measured momentum, not trading
                alpha and not a prediction. See{' '}
                <Link to="/how-it-works" className="text-ink underline underline-offset-4 hover:opacity-70">how it works</Link>.
              </p>
              <p className="font-display text-ink text-lg leading-snug max-w-2xl pt-2">
                &ldquo;{FIREWALL}&rdquo;
              </p>
            </div>
            <div className="lg:col-span-5">
              <div className="space-y-4">
                <div className="font-display font-bold text-xl text-ink">Request a key</div>
                <WaitlistForm
                  source="api-waitlist-footer"
                  layout="stack"
                  apiWaitlist
                  submitLabel="Request early access"
                  confirmTitle="Request received"
                  confirmBody="We issue early-access keys by hand and email each one. Early access is free."
                />
              </div>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
