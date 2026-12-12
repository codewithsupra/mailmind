import type { EmailAddress, ProviderMessage } from '../types/provider';

/** The persona every demo mailbox belongs to. `.invalid` can never resolve, so nothing can reach a real inbox. */
export const DEMO_PERSONA: EmailAddress = { name: 'Alex Rivera', email: 'alex@demo.invalid' };

export const DEMO_LABELS = [
  { id: 'Label_work', name: 'Work' },
  { id: 'Label_travel', name: 'Travel' },
  { id: 'Label_personal', name: 'Personal' },
] as const;

type Flag = 'unread' | 'star' | 'work' | 'travel' | 'personal';
/** [sender key or 'me', hours before the newest message, body, flags]. */
type Line = [string, number, string, Flag[]?];

const PEOPLE: Record<string, EmailAddress> = {
  me: DEMO_PERSONA,
  ada: { name: 'Ada Okafor', email: 'ada.okafor@example.com' },
  sam: { name: 'Sam Rivera', email: 'sam.rivera@example.com' },
  marco: { name: 'Marco Bianchi', email: 'marco.bianchi@example.com' },
  priya: { name: 'Priya Nair', email: 'priya.nair@northwind.example' },
  dev: { name: 'Dev Patel', email: 'dev.patel@northwind.example' },
  jo: { name: 'Jo Lindqvist', email: 'jo.lindqvist@northwind.example' },
  rec: { name: 'Hannah Cole', email: 'hannah.cole@brightpath.example' },
  land: { name: 'Greenfield Property Mgmt', email: 'office@greenfield-homes.example' },
  acct: { name: 'Tomás Herrera', email: 'tomas@herrera-tax.example' },
  mum: { name: 'Mum', email: 'mum@example.com' },
  gym: { name: 'Pulse Fitness', email: 'billing@pulsefitness.example' },
  air: { name: 'TAP Air Portugal', email: 'bookings@flytap.example' },
  isp: { name: 'FiberLink Support', email: 'support@fiberlink.example' },
  acme: { name: 'Dana Whitfield (ACME)', email: 'dana.whitfield@acme-corp.example' },
  conf: { name: 'DevSummit Program Committee', email: 'cfp@devsummit.example' },
  doc: { name: 'Riverside Clinic', email: 'appointments@riverside-clinic.example' },
  sec: { name: 'Google', email: 'no-reply@accounts.example' },
  des: { name: 'Mei Tanaka', email: 'mei@tanaka-design.example' },
  noor: { name: 'Noor Haddad', email: 'noor.haddad@example.com' },
  lena: { name: 'Lena Fischer', email: 'lena.fischer@example.com' },
};

interface Thread {
  subject: string;
  lines: Line[];
}

const T = (subject: string, lines: Line[]): Thread => ({ subject, lines });

const THREADS: Thread[] = [
  T('Dinner on Friday?', [
    ['ada', 52, "Hey! Are you free Friday evening? I found a small Italian place near the river, Trattoria Verde, and they have a table at 7:30. Marco and Noor are in already."],
    ['me', 50, "Friday works. I'll bring a bottle of wine, any preference? And can we make it 8, I have a call that may run late.", ['work']],
    ['ada', 47, "8 is fine, I moved the booking. No wine needed, they have a great list. Can you confirm if you want the vegetarian tasting menu?"],
    ['me', 3, "Yes please, vegetarian for me. See you all Friday at 8 at Trattoria Verde!", ['personal']],
    ['ada', 1, "Perfect, it's booked under Okafor. Don't forget it's cash only for the tip jar 😄", ['unread', 'personal']],
  ]),
  T('Lisbon trip: flights and apartment', [
    ['sam', 300, "Okay, I think we should do Lisbon in October. Flights from here are around 180 each if we book this week. Thoughts?", ['travel']],
    ['me', 296, "Love it. Let's look at the 9th to the 16th. Can you check the apartment in Alfama again, the one with the terrace?", ['travel']],
    ['sam', 280, "Found it, 95 euros a night, free cancellation until September 25. I'll hold it while you check your calendar.", ['travel']],
    ['me', 270, "Calendar is clear. Book the apartment, I'll buy the flights tonight.", ['travel', 'star']],
    ['sam', 100, "Booked! Confirmation attached to the shared folder. Also looking at a day trip to Sintra, the Pena Palace tickets sell out.", ['travel']],
  ]),
  T('Your flight confirmation: LIS 9 Oct', [
    ['air', 268, "Thank you for booking with TAP Air Portugal. Booking reference XK7P2Q. Outbound: 9 October, departs 07:40, arrives Lisbon 10:15. Return: 16 October, departs 18:30. Passenger: Alex Rivera. Check-in opens 48 hours before departure.", ['travel', 'star']],
    ['air', 20, "Reminder: online check-in for your flight to Lisbon opens soon. Baggage allowance is one cabin bag and one personal item. Seat selection is free until 24 hours before departure.", ['travel', 'unread']],
  ]),
  T('Lease renewal for unit 4B', [
    ['land', 500, "Dear resident, your lease for 4B expires on 31 December. We would like to offer a 12 month renewal at 1,450 per month, a 3 percent increase. Please reply by 15 November.", ['personal']],
    ['me', 490, "Thanks for the offer. Is there any flexibility on the increase? I've been a tenant for three years and always paid on time.", ['personal']],
    ['land', 470, "We can do 1,425 for a 24 month renewal. That is our best offer this cycle.", ['personal']],
    ['me', 460, "24 months at 1,425 works for me. Please send the renewal paperwork.", ['personal', 'star']],
  ]),
  T('Q3 roadmap review', [
    ['priya', 120, "Team, the Q3 roadmap review is Thursday at 2pm. Please add your top three priorities to the doc beforehand. Payments reliability is a given, what else belongs on the list?", ['work']],
    ['jo', 118, "I'd like search relevance on the list. Customers keep telling us they can't find old invoices.", ['work']],
    ['dev', 116, "Agree on search. I'd also push for the webhook retry rewrite, it caused two of last quarter's incidents.", ['work']],
    ['me', 110, "Adding: payments reliability, search relevance, webhook retries. I can own the retry rewrite if we trim the dashboard redesign.", ['work']],
    ['priya', 6, "Good list. Alex, you own webhook retries. Let's cut the dashboard redesign to a spike. Draft plan by Wednesday please.", ['work', 'unread', 'star']],
  ]),
  T('Review requested: payments-service #482 idempotency keys', [
    ['dev', 90, "Opened a PR adding idempotency keys to the charge endpoint. Retried requests currently double-charge when the first response times out. Would appreciate your review.", ['work']],
    ['me', 86, "Looking now. One concern: the key store has no TTL, so it grows forever. Can we expire keys after 24 hours?", ['work']],
    ['dev', 84, "Good catch, added a 24h TTL with a nightly cleanup job.", ['work']],
    ['me', 80, "Also the lock around key creation should be per key, not global, or throughput will crater under load.", ['work']],
    ['dev', 70, "Switched to a per-key advisory lock. Benchmarks show no measurable slowdown. Ready for another look.", ['work']],
    ['me', 60, "Approved. Nice work, ship it after the staging soak.", ['work']],
  ]),
  T('Incident postmortem: checkout latency, 14 March', [
    ['jo', 200, "Postmortem draft for the checkout latency incident. Impact: p99 latency rose from 300ms to 9s for 42 minutes, roughly 3 percent of orders failed. Root cause: a connection pool exhaustion after a slow query shipped in the 14:05 deploy.", ['work']],
    ['dev', 196, "Detection was slow, the alert fired 18 minutes after impact started. We should alert on pool saturation, not just error rate.", ['work']],
    ['me', 190, "Action items: add pool saturation alert, add a query timeout of 2 seconds, require explain plans on queries touching the orders table.", ['work']],
    ['priya', 185, "Thanks all. I'll share this with leadership. Let's review progress on the action items in two weeks.", ['work']],
  ]),
  T('Senior engineer interview: scheduling', [
    ['rec', 400, "Hi Alex, I'm Hannah from BrightPath. I came across your profile and think you'd be a strong fit for our senior backend role. Would you be open to a 20 minute intro call this week?"],
    ['me', 396, "Thanks Hannah. I'm happy to chat. Tuesday or Wednesday after 4pm works for me."],
    ['rec', 394, "Wednesday at 4:30pm it is. I'll send a calendar invite. The team is building real-time data pipelines, mostly Go and Postgres."],
    ['rec', 30, "Following up: the engineering team would like to move you to a technical round. It's a 60 minute pairing session, you pick the day next week.", ['unread']],
  ]),
  T('Invoice #1042: brand refresh, final payment', [
    ['des', 340, "Hi Alex, attached is invoice #1042 for the brand refresh: final milestone, 1,800 euros, due in 14 days. Thank you for the great collaboration!", ['personal']],
    ['me', 336, "Thanks Mei, the logo set looks fantastic. I'll pay this by Friday.", ['personal']],
    ['des', 330, "Payment received, thank you! I've uploaded the final source files to the shared folder.", ['personal']],
  ]),
  T('Cancel my membership', [
    ['me', 600, "Hi, I'd like to cancel my gym membership effective the end of this month. Membership number 88213."],
    ['gym', 598, "We're sorry to see you go. Cancellations require 30 days notice. Your membership will end on 30 November and you will be billed one final time on 1 November."],
    ['me', 597, "Understood, thanks for confirming the end date."],
  ]),
  T("Mum's birthday gift ideas", [
    ['sam', 220, "Mum's 65th is in three weeks. Any ideas? She mentioned wanting to learn pottery.", ['personal']],
    ['me', 216, "A pottery weekend workshop could be lovely. There's a studio near her place that does gift vouchers.", ['personal']],
    ['sam', 212, "Love it. Let's split the cost and I'll book it. Can you handle the card and the cake?", ['personal', 'star']],
  ]),
  T('Tax documents for this year', [
    ['acct', 700, "Hi Alex, to prepare your return I need your income statements, the freelance invoices, and receipts for the home office. The deadline for filing is 31 January.", ['personal']],
    ['me', 690, "I'll upload everything to the shared folder this weekend. Is the home office deduction still based on square footage?", ['personal']],
    ['acct', 685, "Yes, square footage and utilities. Also include your health insurance statement, it is deductible.", ['personal']],
  ]),
  T('Conference talk proposal accepted: DevSummit', [
    ['conf', 560, "Congratulations! Your talk \"Idempotency in distributed payments\" has been accepted for DevSummit. The session is 25 minutes plus 5 minutes of questions. Please confirm by 20 June.", ['work', 'star']],
    ['me', 555, "Thrilled to confirm! Is there a speaker dinner, and is travel covered?", ['work']],
    ['conf', 540, "Yes to the dinner. We cover one night of accommodation and economy travel up to 400 euros. Slides are due two weeks before.", ['work']],
    ['me', 530, "Perfect. I'll send a draft outline next month.", ['work']],
  ]),
  T('Appointment reminder: annual checkup', [
    ['doc', 240, "This is a reminder of your appointment on Tuesday at 9:15am with Dr. Alvarez. Please arrive 10 minutes early and bring your insurance card. Fasting is not required.", ['personal']],
    ['me', 238, "Confirmed, thank you.", ['personal']],
  ]),
  T('Book club: November pick', [
    ['noor', 160, "It's my turn to pick! I'm thinking 'The Overstory'. Long, but it will make for a great discussion. Objections?", ['personal']],
    ['lena', 158, "Yes please, I've wanted to read it for ages. Can we meet on the 22nd?", ['personal']],
    ['me', 156, "Count me in for the 22nd. I'll bring the snacks this time.", ['personal']],
  ]),
  T('Bike repair quote', [
    ['marco', 360, "Took your bike to the shop. Rear derailleur is bent and the chain is worn out. They quote 85 euros for parts and labour.", ['personal']],
    ['me', 358, "That's fine, go ahead. Thanks for dropping it off!", ['personal']],
  ]),
  T('Wedding RSVP: Lena and Jonas', [
    ['lena', 480, "We're getting married on 14 June at the lake house! Please RSVP by 1 May. Dietary needs and plus-ones on the form.", ['personal', 'star']],
    ['me', 470, "Congratulations!! Yes, I'll be there. Vegetarian, no plus-one.", ['personal']],
    ['lena', 468, "Wonderful, you're on the list. We'll share the schedule soon.", ['personal']],
  ]),
  T('New sign-in from Chrome on Linux', [
    ['sec', 72, "Your account was just signed in to from a new Linux device. If this was you, you don't need to do anything. If not, secure your account now.", ['unread']],
    ['sec', 5, "A new sign-in to your account was detected from Lisbon, Portugal. If this wasn't you, change your password.", ['unread']],
  ]),
  T('Team offsite planning', [
    ['priya', 420, "Let's plan the autumn offsite. Options: a coastal town two hours away, or a cabin in the mountains. Budget is 600 per head.", ['work']],
    ['jo', 416, "Coast, please. We can do a morning run on the beach and a workshop in the afternoon.", ['work']],
    ['dev', 412, "Mountains for me, but I'll go wherever there's good coffee. Can we avoid the first week of October? Release freeze.", ['work']],
    ['me', 408, "I'll compare quotes for both. Coast has a venue with a projector and a kitchen, which is handy for the workshop.", ['work']],
    ['priya', 400, "Great, send the comparison by Friday and we'll vote.", ['work']],
  ]),
  T('Feedback on the reporting dashboard', [
    ['acme', 180, "Hi Alex, our finance team loves the new reporting dashboard, but exports to CSV take over a minute for large date ranges. Could you look into it?", ['work']],
    ['me', 176, "Thanks for the feedback Dana. I've reproduced the slow export; it loads every row into memory. I'll switch to streaming.", ['work']],
    ['acme', 172, "That would be great. Our quarter close is on the 30th so timing matters.", ['work']],
    ['me', 100, "Streaming export is deployed. Your 12 month export now completes in about six seconds. Let me know how it goes!", ['work']],
  ]),
  T('Intern onboarding checklist', [
    ['priya', 280, "Our summer intern starts Monday. Alex, can you be their onboarding buddy? Checklist is in the wiki.", ['work']],
    ['me', 276, "Happy to. I'll set up their laptop access and a first small ticket in the payments repo.", ['work']],
    ['jo', 272, "I'll add them to the standup and the architecture reading list.", ['work']],
  ]),
  T('Internet outage: ticket FL-30417', [
    ['me', 36, "My fiber connection has been down since last night. The router shows no light on the fiber port. Account 55021."],
    ['isp', 34, "Sorry about that. We detected a cut on the line in your area and a technician is scheduled to repair it between 12:00 and 16:00 today. We'll credit one day of service."],
    ['isp', 8, "Service has been restored. Please restart your router if you still see issues. A credit has been applied to your next invoice.", ['unread']],
  ]),
  T('Photography weekend in the hills', [
    ['marco', 140, "Want to do a photography weekend? The forecast is clear on the 18th and 19th, great light for sunrise shots from the ridge.", ['personal']],
    ['me', 136, "Yes! I'll bring the tripod and the 70-200 lens. Early start?", ['personal']],
  ]),
  T('Maintainers sync: release 2.4', [
    ['dev', 250, "Open source side project: we should cut release 2.4 this month. There are 14 merged PRs and two open issues blocking.", ['work']],
    ['me', 246, "I can triage the two blockers tonight. One is a docs fix, the other is a flaky test on Windows.", ['work']],
    ['dev', 240, "Thanks. I'll draft the changelog.", ['work']],
  ]),
  T('Sofa for sale', [
    ['noor', 130, "Moving out and selling my grey three-seater sofa, 150 euros, pick-up only. Interested?", ['personal']],
    ['me', 126, "Maybe! Is it from a pet-free home, and what are the dimensions?", ['personal']],
    ['noor', 124, "Pet-free, 210 by 90 centimetres. Fits through a standard door.", ['personal']],
  ]),
  T('Hackathon team: Saturday build', [
    ['jo', 330, "Hackathon next Saturday! Idea: an email assistant that summarises long threads and drafts replies. Who's in?", ['work']],
    ['me', 326, "In. I can build the sync and the search piece, embeddings in Postgres.", ['work']],
    ['dev', 322, "I'll do the front end. Let's meet Friday evening to plan the demo.", ['work']],
  ]),
  T('Visa appointment confirmation', [
    ['air', 600, "Your visa appointment is confirmed for 3 September at 10:30. Please bring your passport, one photo, and proof of accommodation.", ['travel']],
    ['me', 598, "Thanks, I have the documents ready.", ['travel']],
    ['air', 590, "Reminder: biometrics are taken at the appointment, so allow 45 minutes.", ['travel']],
  ]),
];

interface Series {
  from: EmailAddress;
  subject: (n: number) => string;
  body: (n: number) => string;
  count: number;
  startHoursAgo: number;
  everyHours: number;
  flags?: Flag[];
}

const TOPICS = ['Rust 2026 edition', 'Postgres 18 query planner', 'WebAssembly components', 'Edge runtimes explained', 'Vector search at scale', 'Testing flaky systems', 'Observability on a budget', 'Zero-downtime migrations'];
const RECIPES = ['one-pan lemon chicken', 'roasted chickpea salad', 'mushroom risotto', 'miso aubergine', 'shakshuka', 'banana bread', 'tomato soup with basil', 'garlic noodles'];

const SERIES: Series[] = [
  {
    from: { name: 'The Pragmatic Weekly', email: 'editor@pragmaticweekly.example' },
    subject: (n) => `The Pragmatic Weekly #${140 + n}: ${TOPICS[n % TOPICS.length]}`,
    body: (n) => `This week: a deep dive into ${TOPICS[n % TOPICS.length]}, three tools worth trying, and a reader question about keeping services simple as teams grow. Read time: 9 minutes.`,
    count: 14,
    startHoursAgo: 12,
    everyHours: 168,
    flags: ['work'],
  },
  {
    from: { name: 'Weeknight Kitchen', email: 'hello@weeknightkitchen.example' },
    subject: (n) => `This week's recipe: ${RECIPES[n % RECIPES.length]}`,
    body: (n) => `Dinner in 30 minutes: ${RECIPES[n % RECIPES.length]}. Ingredients are all pantry staples, and there's a vegetarian swap if you need one. Save it for Thursday.`,
    count: 10,
    startHoursAgo: 40,
    everyHours: 168,
  },
  {
    from: { name: 'Northwind Platform', email: 'notifications@northwind.example' },
    subject: (n) => `[payments-service] Build #${3200 + n} ${n % 4 === 0 ? 'failed' : 'passed'}`,
    body: (n) => (n % 4 === 0 ? `Build #${3200 + n} failed on main: 1 test failing in webhooks.retry.spec. See the pipeline log for the stack trace.` : `Build #${3200 + n} passed on main in 6m 12s. All 1,284 tests green. Deployed to staging.`),
    count: 20,
    startHoursAgo: 8,
    everyHours: 14,
    flags: ['work'],
  },
  {
    from: { name: 'Calendar', email: 'calendar-notification@calendar.example' },
    subject: (n) => ['Invitation: Weekly planning', 'Reminder: 1:1 with Priya', 'Invitation: Design review', 'Reminder: Sprint demo', 'Updated: Roadmap review'][n % 5],
    body: (n) => ['Mondays at 9:30am, 45 minutes. Join with the video link in the event.', 'Tomorrow at 11:00am. Agenda: webhook retries, growth plan, vacation coverage.', 'Thursday at 3pm. Please review the mock-ups beforehand.', 'Friday at 4pm in the main room. Each team gets five minutes.', 'Time changed to Thursday 2pm. The agenda is in the shared doc.'][n % 5],
    count: 18,
    startHoursAgo: 18,
    everyHours: 22,
    flags: ['work'],
  },
  {
    from: { name: 'Ride Share', email: 'receipts@rideshare.example' },
    subject: (n) => `Your trip receipt: ${(8.4 + n * 1.35).toFixed(2)} EUR`,
    body: (n) => `Thanks for riding. Trip of ${3 + n} km, total ${(8.4 + n * 1.35).toFixed(2)} EUR charged to your card ending 4242. Rate your driver to help us improve.`,
    count: 12,
    startHoursAgo: 30,
    everyHours: 60,
  },
  {
    from: { name: 'Corner Books', email: 'orders@cornerbooks.example' },
    subject: (n) => `Order CB-${7700 + n} has shipped`,
    body: (n) => `Your order CB-${7700 + n} is on its way. Estimated delivery in ${2 + (n % 3)} days. Track the parcel with the link below. Thank you for supporting independent bookshops.`,
    count: 6,
    startHoursAgo: 55,
    everyHours: 190,
    flags: ['personal'],
  },
  {
    from: { name: 'StreamBox', email: 'billing@streambox.example' },
    subject: (n) => `Your StreamBox receipt for ${['April', 'May', 'June', 'July', 'August', 'September'][n % 6]}`,
    body: (n) => `Payment of 11.99 EUR received for your ${['April', 'May', 'June', 'July', 'August', 'September'][n % 6]} subscription. Your plan renews automatically. Manage it any time in your account settings.`,
    count: 6,
    startHoursAgo: 90,
    everyHours: 720,
  },
  {
    from: { name: 'Code Hosting', email: 'noreply@codehosting.example' },
    subject: (n) => ['Security advisory: dependency vulnerability', 'New comment on pull request', 'Your weekly digest', 'Dependabot: 3 updates available'][n % 4],
    body: (n) => ['A high severity advisory affects a package used by your repository. A patched version is available, upgrade as soon as possible.', 'Dev Patel commented on your pull request: looks good to me, just one small nit about the variable name.', 'You merged 7 pull requests and reviewed 12 this week. Your streak is 23 days.', 'Three dependency updates are available for your projects. All checks pass; merge to apply.'][n % 4],
    count: 12,
    startHoursAgo: 26,
    everyHours: 40,
    flags: ['work'],
  },
  {
    from: { name: 'Lena Fischer', email: 'lena.fischer@example.com' },
    subject: (n) => ['Weekend plans?', 'Photos from the lake', 'Can you recommend a dentist?', 'Thank you!!'][n % 4],
    body: (n) => ['Are you around this weekend? I was thinking of a picnic if the weather holds.', "Finally sorted the photos from the lake trip, the sunset ones are the best. Link below.", "Do you know a good dentist nearby? Mine retired and I've been putting this off.", 'Thanks again for helping us move on Saturday, we could not have done it without you.'][n % 4],
    count: 4,
    startHoursAgo: 150,
    everyHours: 170,
    flags: ['personal'],
  },
];

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

function toMessage(id: string, threadId: string, subject: string, sender: string, from: EmailAddress, hoursAgo: number, body: string, flags: Flag[], base: Date, inReplyTo: string | null): ProviderMessage {
  const mine = sender === 'me';
  const date = new Date(base.getTime() - hoursAgo * 3_600_000).toISOString();
  const labels: string[] = [mine ? 'SENT' : 'INBOX'];
  if (flags.includes('unread') && !mine) labels.push('UNREAD');
  if (flags.includes('star')) labels.push('STARRED');
  if (flags.includes('work')) labels.push('Label_work');
  if (flags.includes('travel')) labels.push('Label_travel');
  if (flags.includes('personal')) labels.push('Label_personal');
  const text = `${body}\n\n${mine ? 'Alex' : (from.name ?? '').split(' ')[0]}`;
  return {
    id,
    threadId,
    syncCursor: '0',
    from,
    to: mine ? [PEOPLE.ada] : [DEMO_PERSONA],
    cc: [],
    bcc: [],
    subject: inReplyTo ? `Re: ${subject}` : subject,
    date,
    messageIdHeader: `<${id}@demo.invalid>`,
    inReplyTo,
    text,
    html: null,
    snippet: body.slice(0, 140),
    labels,
    isRead: !labels.includes('UNREAD'),
    isStarred: labels.includes('STARRED'),
    receivedAt: date,
    sizeBytes: text.length + 400,
    attachments: [],
  };
}

/**
 * The seeded mailbox: threads and newsletters, receipts and notifications, about 200 messages. Deterministic:
 * the same call always returns the same mail, with dates relative to `base` (the newest message is near `base`).
 */
export function buildCorpus(base: Date = new Date()): ProviderMessage[] {
  const out: ProviderMessage[] = [];
  THREADS.forEach((thread, t) => {
    const threadId = `demo-thread-${String(t + 1).padStart(3, '0')}-${slug(thread.subject).slice(0, 24)}`;
    let previous: string | null = null;
    thread.lines.forEach(([sender, hoursAgo, body, flags], i) => {
      const id = `${threadId}-m${i + 1}`;
      const from = PEOPLE[sender];
      out.push(toMessage(id, threadId, thread.subject, sender, from, hoursAgo, body, flags ?? [], base, previous));
      previous = `<${id}@demo.invalid>`;
    });
  });
  SERIES.forEach((series, s) => {
    for (let n = 0; n < series.count; n++) {
      const id = `demo-feed-${s + 1}-${String(n + 1).padStart(2, '0')}`;
      const flags: Flag[] = [...(series.flags ?? []), ...(n === 0 && s % 2 === 0 ? (['unread'] as Flag[]) : [])];
      out.push(toMessage(id, id, series.subject(n), 'x', series.from, series.startHoursAgo + n * series.everyHours, series.body(n), flags, base, null));
    }
  });
  return out.sort((a, b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt));
}
