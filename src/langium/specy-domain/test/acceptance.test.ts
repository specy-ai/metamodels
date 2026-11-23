/**
 * Acceptance tests exported from a run (ACCEPTANCE-METAMODEL.md): the export from a
 * generation's exact steps (`acceptanceTests`), the document's schema and rules
 * (`validateAcceptance`), and `specy tests`. The example is the orders run in
 * examples/ecommerce/v2/tests/: confirming a draft order is refused, its payment is
 * captured, the order is confirmed.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { parse as yamlParse } from 'yaml';
import { acceptanceTests, read, readAcceptance, validateAcceptance, validateGeneration } from '../src/formats/index.js';
import { runTests, type TestsOptions } from '../src/cli/tests.js';

const examples = resolve(import.meta.dirname, '../../../../examples');
const checkout = resolve(examples, 'ecommerce/v2/tests/checkout.generation.json');
const committed = resolve(examples, 'ecommerce/v2/tests/checkout.acceptance.json');
const ordersDomain = resolve(examples, 'ecommerce/v2/orders.domain');
const TIMEOUT = 120_000;

type Obj = Record<string, any>;
const messages = (ds: { severity: string; code?: string; message: string }[]) => ds.map(d => `${d.severity} ${d.code ?? ''} ${d.message}`);

let work: string;
let model: Obj;
let generation: Obj;
beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'specy-tests-test-'));
    const parsed = await read({ text: readFileSync(ordersDomain, 'utf8'), fileName: ordersDomain });
    model = parsed.model as Obj;
    generation = JSON.parse(readFileSync(checkout, 'utf8'));
}, TIMEOUT);
afterAll(() => rmSync(work, { recursive: true, force: true }));

async function tests(opts: Partial<TestsOptions> & { generation: string }) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runTests(opts, { stdout: c => out.push(String(c)), stderr: c => err.push(String(c)), cwd: work, env: process.env });
    return { code, stdout: out.join(''), stderr: err.join('') };
}

/** A small generation, built here: what the rules are about, without a model behind it. */
function story(log: Obj[], individuals: Obj[], more: Obj = {}): Obj {
    return {
        $schema: 'https://specy.ai/schemas/generation/1.json',
        name: 'story',
        kind: 'story',
        synthetic: true,
        createdAt: '2026-03-01T00:00:00Z',
        model: { id: 'orders', digest: 'f'.repeat(64) },
        recipe: { tool: 'test', version: '1', seed: '1', asOf: '2026-03-01T00:00:00Z' },
        individuals,
        log,
        ...more,
    };
}
const order = (id: string, status: string, more: Obj = {}) => ({ $entity: 'Order', $id: id, status, customer: { $ref: 'Customer', id: 'c-1' }, ...more });
const customer = { $entity: 'Customer', $id: 'c-1', name: 'Sample customer', status: 'active' };
const elsewhere = { $entity: 'Customer', $id: 'c-2', name: 'Another customer', status: 'active' };
const confirm = (step: number, more: Obj = {}) => ({
    step,
    at: '2026-03-02T09:00:00Z',
    kind: 'command',
    origin: 'invocation',
    outcome: 'accepted',
    about: { $ref: 'Order', id: 'o-1' },
    operation: 'Confirm an order after payment',
    command: { name: 'ConfirmOrder', arguments: { orderId: 'o-1' } },
    transition: { machine: 'OrderLifecycle', from: 'draft', to: 'confirmed' },
    changes: [
        { target: { $ref: 'Order', id: 'o-1' }, path: 'confirmedAt', from: null, to: '2026-03-02T09:00:00Z' },
        { target: { $ref: 'Order', id: 'o-1' }, path: 'status', from: 'draft', to: 'confirmed' },
    ],
    events: [{ id: 'e-1', name: 'OrderConfirmed', payload: { orderId: 'o-1', confirmedAt: '2026-03-02T09:00:00Z' } }],
    ...more,
});

describe('the orders run exported as acceptance tests', () => {
    it('writes the example as committed, and it validates', async () => {
        // the example's folders, copied: the document names the generation and the model relative to itself
        mkdirSync(join(work, 'v2/tests'), { recursive: true });
        copyFileSync(ordersDomain, join(work, 'v2/orders.domain'));
        copyFileSync(checkout, join(work, 'v2/tests/checkout.generation.json'));
        const r = await tests({ generation: 'v2/tests/checkout.generation.json' });
        expect(r.code, r.stderr).toBe(0);
        expect(r.stderr).toMatch(/3 test\(s\), steps 28 to 30, given: the neighbourhood/);
        expect(readFileSync(join(work, 'v2/tests/checkout.acceptance.json'), 'utf8')).toBe(readFileSync(committed, 'utf8'));
        expect(messages(readAcceptance({ text: readFileSync(committed, 'utf8'), fileName: committed }).diagnostics)).toEqual([]);
    }, TIMEOUT);

    it('says what the model decided: refused with the rule and its words, captured, confirmed', () => {
        const { document, problems } = acceptanceTests(generation, { model });
        expect(problems).toEqual([]);
        const [refused, captured, confirmed] = document!.tests as Obj[];
        expect(refused.name).toBe('Confirm an order after payment: refused (precondition paymentMustBeCaptured)');
        expect(refused.steps[0].then).toEqual({ outcome: 'rejected', rejection: { kind: 'precondition', precondition: 'paymentMustBeCaptured', reason: 'An order is only confirmed once its payment has been captured' } });
        // the given is the state before the step: the draft order and its pending payment, and their neighbours
        const status = (t: Obj, e: string) => t.given.individuals.filter((i: Obj) => i.$entity === e).map((i: Obj) => i.status);
        expect(status(refused, 'Order')).toEqual(['draft']);
        expect(status(refused, 'Payment')).toEqual(['pending']);
        expect(refused.given.complete).toBe(false);
        expect(captured.steps[0].then).toMatchObject({ outcome: 'accepted', transitions: [{ machine: 'PaymentLifecycle', from: 'pending', to: 'captured' }] });
        expect(captured.steps[0].then.events[0].payload.capturedAt).toEqual({ $now: '+0s' });
        // each test starts from the state just before its step: the payment is captured before the confirmation
        expect(status(confirmed, 'Payment')).toEqual(['captured']);
        expect(confirmed.steps[0].then.changes).toEqual([
            { target: { $ref: 'Order', id: expect.any(String) }, path: 'confirmedAt', from: null, to: { $now: '+0s' } },
            { target: { $ref: 'Order', id: expect.any(String) }, path: 'status', from: 'draft', to: 'confirmed' },
        ]);
        expect(confirmed.steps[0].then.events).toEqual([{ name: 'OrderConfirmed', payload: { orderId: expect.any(String), confirmedAt: { $now: '+0s' } } }]);
    });

    it('as a sequence: one test, the given before the first step, the steps in order', () => {
        const { document } = acceptanceTests(generation, { model, sequence: true });
        const [only, ...rest] = document!.tests as Obj[];
        expect(rest).toEqual([]);
        expect(only.name).toBe('checkout: steps 28 to 30');
        expect(only.steps.map((s: Obj) => [s.step, s.when.command, s.then.outcome])).toEqual([
            [28, 'ConfirmOrder', 'rejected'],
            [29, 'CapturePayment', 'accepted'],
            [30, 'ConfirmOrder', 'accepted'],
        ]);
        expect(only.given.individuals.find((i: Obj) => i.$entity === 'Payment').status).toBe('pending');
        expect(validateAcceptance(document)).toEqual([]);
    });

    it('with the whole state: every instance before the step, and complete', () => {
        const { document } = acceptanceTests(generation, { model, from: 28, to: 28, wholeState: true });
        const given = (document!.tests as Obj[])[0].given;
        expect(given.individuals).toHaveLength(generation.individuals.length);
        expect(given.complete).toBe(true);
    });
});

describe('what a test asserts, and what it leaves to the model', () => {
    const placeOrder = {
        step: 1,
        at: '2026-03-02T09:00:00Z',
        kind: 'command',
        origin: 'invocation',
        outcome: 'accepted',
        about: { $ref: 'Order', id: 'o-9' },
        operation: 'Place a new order',
        command: { name: 'PlaceOrder', arguments: { customerId: 'c-1', commandId: 'k-1' } },
        transition: { machine: 'OrderLifecycle', from: '[*]', to: 'draft' },
        created: [{ $ref: 'Order', id: 'o-9' }],
        changes: [
            { target: { $ref: 'Order', id: 'o-9' }, path: 'status', to: 'draft' },
            { target: { $ref: 'Order', id: 'o-9' }, path: 'placedAt', to: '2026-03-02T09:00:00Z' },
            { target: { $ref: 'Order', id: 'o-9' }, path: 'deliveryBy', to: '2026-03-16' },
            { target: { $ref: 'Order', id: 'o-9' }, path: 'reference', to: 'R-77', by: 'default' },
        ],
        events: [{ id: 'e-9', name: 'OrderPlaced', payload: { orderId: 'o-9', placedAt: '2026-03-02T09:00:00Z' } }],
    };
    const commands = { modules: [{ definitions: { commands: [{ kind: 'command', name: 'PlaceOrder', identity: { name: 'commandId', type: 'uuid' } }, { kind: 'command', name: 'ConfirmOrder', identity: { name: 'orderId', type: 'uuid' } }] } }] };

    it('binds a drawn identity by name, writes instants relative to the clock, and asserts no default value', () => {
        const g = story([placeOrder, confirm(2, { about: { $ref: 'Order', id: 'o-9' }, command: { name: 'ConfirmOrder', arguments: { orderId: 'o-9' } }, changes: [], events: [] })], [customer, order('o-9', 'confirmed')]);
        const { document, problems } = acceptanceTests(g, { model: commands, sequence: true, from: 1 });
        expect(problems).toEqual([]);
        const [place, again] = (document!.tests as Obj[])[0].steps;
        // the model draws the command's identity: left out; the created order is bound where it first appears
        expect(place.when).toEqual({ command: 'PlaceOrder', operation: 'Place a new order', arguments: { customerId: 'c-1' } });
        expect(place.then.created).toEqual([{ $ref: 'Order', id: { $bind: 'order1' } }]);
        expect(place.then.transitions[0].about).toEqual({ $ref: 'Order', id: { $bind: 'order1' } });
        expect(place.then.changes.map((c: Obj) => c.to)).toEqual(['draft', { $now: '+0s' }, { $today: '+2w' }, { $any: true }]);
        // an event's own identity is not written
        expect(place.then.events).toEqual([{ name: 'OrderPlaced', payload: { orderId: { $bind: 'order1' }, placedAt: { $now: '+0s' } } }]);
        // a later when names it by its binding
        expect(again.when.arguments).toEqual({ orderId: { $bind: 'order1' } });
        expect(validateAcceptance(document)).toEqual([]);
        // without the model, the identity is kept, and that is said
        const bare = acceptanceTests(g, { from: 1, to: 1 });
        expect((bare.document!.tests as Obj[])[0].steps[0].when.arguments).toEqual({ customerId: 'c-1', commandId: 'k-1' });
        expect(bare.problems.map(p => p.message)).toEqual(['no model given: a command identity the model draws is kept in the when']);
    });

    it('writes the step\'s clock as the clock even when the given holds that instant, and another held instant literally', () => {
        const held = { ...customer, createdAt: '2026-03-02T09:00:00Z', birthDate: '1990-01-01' };
        const g = story([confirm(1, { events: [{ id: 'e-1', name: 'OrderConfirmed', payload: { orderId: 'o-1', confirmedAt: '2026-03-02T09:00:00Z', customerSince: '1990-01-01', day: '2026-03-02' } }] })], [held, order('o-1', 'confirmed', { confirmedAt: '2026-03-02T09:00:00Z' })]);
        const then = (acceptanceTests(g, { model: commands, from: 1 }).document!.tests as Obj[])[0].steps[0].then;
        expect(then.events[0].payload).toEqual({ orderId: 'o-1', confirmedAt: { $now: '+0s' }, customerSince: '1990-01-01', day: { $today: '+0d' } });
    });

    it('keeps of a refusal the rule and the model\'s words only', () => {
        const refused = {
            step: 1,
            at: '2026-03-02T09:00:00Z',
            kind: 'command',
            origin: 'invocation',
            outcome: 'rejected',
            about: { $ref: 'Order', id: 'o-1' },
            operation: 'Ship a confirmed order',
            command: { name: 'ShipOrder', arguments: { orderId: 'o-1' } },
            rejection: { kind: 'not-in-state', machine: 'OrderLifecycle', from: ['confirmed'], state: 'draft', reason: 'no transition leaves draft on this operation', unknown: false },
        };
        const { document } = acceptanceTests(story([refused], [customer, order('o-1', 'draft')]), { model: commands, from: 1 });
        expect((document!.tests as Obj[])[0].steps[0].then).toEqual({ outcome: 'rejected', rejection: { kind: 'not-in-state', machine: 'OrderLifecycle', from: ['confirmed'], state: 'draft' } });
    });

    it('rebuilds the state before the step from the later steps, and keeps to what the steps touch', () => {
        const ship = {
            step: 2,
            at: '2026-03-03T09:00:00Z',
            kind: 'command',
            origin: 'invocation',
            outcome: 'accepted',
            about: { $ref: 'Order', id: 'o-1' },
            operation: 'Ship a confirmed order',
            command: { name: 'ShipOrder', arguments: { orderId: 'o-1' } },
            transition: { machine: 'OrderLifecycle', from: 'confirmed', to: 'shipped' },
            created: [{ $ref: 'Shipment', id: 's-1' }],
            removed: [{ $entity: 'Hold', $id: 'h-1', order: { $ref: 'Order', id: 'o-1' } }],
            changes: [{ target: { $ref: 'Order', id: 'o-1' }, path: 'status', from: 'confirmed', to: 'shipped' }],
        };
        const final = [customer, elsewhere, order('o-1', 'shipped', { confirmedAt: '2026-03-02T09:00:00Z' }), { $entity: 'Shipment', $id: 's-1', order: { $ref: 'Order', id: 'o-1' } }];
        const g = story([confirm(1), ship], final);
        expect(validateGeneration(g).filter(d => d.severity === 'error')).toEqual([]);
        const { document } = acceptanceTests(g, { model: commands, from: 1, to: 1 });
        const given = (document!.tests as Obj[])[0].given;
        // before step 1: draft, no confirmedAt yet, no shipment, the hold that step 2 removed still there; the other customer is not read
        expect(given.individuals).toEqual([customer, order('o-1', 'draft', { confirmedAt: null }), { $entity: 'Hold', $id: 'h-1', order: { $ref: 'Order', id: 'o-1' } }]);
        expect(given.at).toBe('2026-03-02T09:00:00Z');
    });

    it('gives the read set when every step records it, and says the given is complete', () => {
        const g = story([confirm(1, { reads: [{ $ref: 'Order', id: 'o-1' }, { all: 'Customer' }] })], [customer, elsewhere, order('o-1', 'confirmed')]);
        expect(validateGeneration(g).filter(d => d.severity === 'error')).toEqual([]);
        const given = (acceptanceTests(g, { model: commands, from: 1 }).document!.tests as Obj[])[0].given;
        expect(given.individuals.map((i: Obj) => i.$id)).toEqual(['c-1', 'c-2', 'o-1']);
        expect(given.complete).toBe(true);
        // an instance a value only names (a call's argument) is not read, and not given
        const named = story([confirm(1, { reads: [{ $ref: 'Order', id: 'o-1' }], calls: [{ target: 'NotificationService.notifyCustomer', arguments: { customerId: 'c-2' } }] })], [customer, elsewhere, order('o-1', 'confirmed')]);
        expect((acceptanceTests(named, { model: commands, from: 1 }).document!.tests as Obj[])[0].given.individuals.map((i: Obj) => i.$id)).toEqual(['o-1']);
        // an inexact step reads nothing it can vouch for
        expect(validateGeneration(story([confirm(1, { exact: false, reads: [] })], [customer, order('o-1', 'confirmed')])).filter(d => d.code === 'GEN-READS').map(d => d.message)).toEqual([
            '/log/0/reads is on a step that is not exact: what a step read is recorded by an interpreter, on an exact step',
        ]);
    });

    it('lists what the agenda ran because of a step, and exports it as a test of its own too', () => {
        const notify = {
            step: 2,
            at: '2026-03-02T09:00:00Z',
            kind: 'command',
            origin: 'agenda',
            causedBy: { step: 1, event: 'OrderConfirmed' },
            outcome: 'accepted',
            about: { $ref: 'Order', id: 'o-1' },
            operation: 'Notify customer when order is confirmed',
            command: { name: 'NotifyOrderConfirmation', arguments: { orderId: 'o-1' } },
            calls: [{ target: 'NotificationService.notifyCustomer', arguments: { customerId: 'c-1', message: 'Your order has been confirmed' }, stub: 'NotificationService.notifyCustomer' }],
        };
        const cancel = { ...confirm(3), operation: 'Cancel an order', command: { name: 'CancelOrder', arguments: { orderId: 'o-1' } }, transition: { machine: 'OrderLifecycle', from: 'confirmed', to: 'cancelled' }, changes: [{ target: { $ref: 'Order', id: 'o-1' }, path: 'status', from: 'confirmed', to: 'cancelled' }], events: [] };
        const stubs = [{ operation: 'NotificationService.notifyCustomer', author: 'agent', file: 'orders.stubs/NotificationService.notifyCustomer.ts', sha256: 'a'.repeat(64) }];
        const g = story([confirm(1), notify, cancel], [customer, order('o-1', 'cancelled')], { stubs });
        const one = acceptanceTests(g, { model: commands });
        const [first, second, third] = one.document!.tests as Obj[];
        expect(first.steps[0].when.runUntilQuiet).toBe(true);
        expect(first.steps[0].then.causes).toEqual([
            { step: 2, when: { command: 'NotifyOrderConfirmation', operation: 'Notify customer when order is confirmed', arguments: { orderId: 'o-1' } }, then: { outcome: 'accepted', calls: [{ target: 'NotificationService.notifyCustomer', arguments: { customerId: 'c-1', message: 'Your order has been confirmed' } }] } },
        ]);
        expect([second.steps[0].step, third.steps[0].step]).toEqual([2, 3]);
        // the written stub that acted goes with the tests, its file where the document is
        expect(acceptanceTests(g, { model: commands, relocate: f => `../${f}` }).document!.stubs).toEqual([{ ...stubs[0], file: '../orders.stubs/NotificationService.notifyCustomer.ts' }]);
        // made due for a later instant (a reaction's latency), it is not a cause: running until quiet at the clock would not run it
        const later = acceptanceTests(story([confirm(1), { ...notify, at: '2026-03-02T09:01:00Z' }, { ...cancel, at: '2026-03-02T09:02:00Z' }], [customer, order('o-1', 'cancelled')], { stubs }), { model: commands });
        const [triggered, own] = later.document!.tests as Obj[];
        expect(triggered.steps[0].when.runUntilQuiet).toBeUndefined();
        expect(triggered.steps[0].then.causes).toBeUndefined();
        expect(own.steps[0]).toMatchObject({ step: 2, when: { command: 'NotifyOrderConfirmation' } });
        expect(own.given.at).toBe('2026-03-02T09:01:00Z');
        // read as a story, it is a run to its instant, whose then lists what the agenda ran
        const story9 = acceptanceTests(story([confirm(1), { ...notify, at: '2026-03-02T09:01:00Z' }, { ...cancel, at: '2026-03-02T09:02:00Z' }], [customer, order('o-1', 'cancelled')], { stubs }), { model: commands, sequence: true });
        const seqSteps = (story9.document!.tests as Obj[])[0].steps;
        expect(seqSteps.map((s: Obj) => s.step ?? s.when.runUntil)).toEqual([1, '2026-03-02T09:01:00Z', 3]);
        expect(seqSteps[1].then.causes.map((c: Obj) => [c.step, c.when.command])).toEqual([[2, 'NotifyOrderConfirmation']]);
        expect(seqSteps[2].when.at).toBe('2026-03-02T09:02:00Z');
        expect(validateAcceptance(story9.document)).toEqual([]);
        // what a step before the sequence armed cannot fall due in it: it stays a when of its own
        const from2 = acceptanceTests(story([confirm(1), { ...notify, at: '2026-03-02T09:01:00Z' }, { ...cancel, at: '2026-03-02T09:02:00Z' }], [customer, order('o-1', 'cancelled')], { stubs }), { model: commands, sequence: true, from: 2 });
        expect((from2.document!.tests as Obj[])[0].steps.map((s: Obj) => [s.step, s.when.command])).toEqual([[2, 'NotifyOrderConfirmation'], [3, 'CancelOrder']]);
        // read as a story, what the agenda ran is the first step's cause, not a when of its own
        const seq = acceptanceTests(g, { model: commands, sequence: true });
        expect((seq.document!.tests as Obj[])[0].steps.map((s: Obj) => s.step)).toEqual([1, 3]);
        expect(validateAcceptance(seq.document)).toEqual([]);
    });

    it('folds an edit into the state, leaves a refresh out, and passes over a step it cannot run again', () => {
        const edit = { step: 2, at: '2026-03-02T10:00:00Z', kind: 'edit', origin: 'edit', patch: 0, about: { $ref: 'Order', id: 'o-1' }, changes: [{ target: { $ref: 'Order', id: 'o-1' }, path: 'note', from: null, to: 'by hand' }] };
        const refresh = { step: 3, at: '2026-03-02T10:00:00Z', kind: 'refresh', origin: 'agenda', projection: { entity: 'OrderView' }, changes: [] };
        const patches = [{ op: 'set', target: { $ref: 'Order', id: 'o-1' }, path: 'note', value: 'by hand', at: '2026-03-02T10:00:00Z' }];
        const g = story([confirm(1), edit, refresh, confirm(4, { at: '2026-03-02T11:00:00Z', origin: 'invocation', transition: undefined, changes: [], events: [] })], [customer, order('o-1', 'confirmed', { note: 'by hand' })], { patches });
        const r = acceptanceTests(g, { model: commands, sequence: true, from: 1 });
        expect(r.problems.map(p => p.message)).toEqual(['step 3 is a refresh: refreshes are not exported as tests']);
        const steps = (r.document!.tests as Obj[])[0].steps;
        expect(steps.map((s: Obj) => s.step)).toEqual([1, 4]);
        expect(steps[1].when.at).toBe('2026-03-02T11:00:00Z');
        // a step that is not exact, or records no arguments, is named and not exported; with nothing left, nothing is
        const inexact = acceptanceTests(story([confirm(1, { exact: false })], [customer, order('o-1', 'confirmed')]), { model: commands, from: 1 });
        expect(inexact.document).toBeUndefined();
        expect(inexact.problems.map(p => `${p.severity} ${p.message}`)).toEqual([
            'warning step 1 is not exact (it may have set what it does not list): it cannot be run again, and is not exported',
            'error steps 1 to 1 hold no exact command or event to export',
        ]);
        const bare = acceptanceTests(story([confirm(1, { command: { name: 'ConfirmOrder' } })], [customer, order('o-1', 'confirmed')]), { model: commands, from: 1 });
        expect(bare.problems[0].message).toBe('step 1 (ConfirmOrder) does not record its arguments: it cannot be run again, and is not exported');
        expect(acceptanceTests(story([confirm(1)], [customer]), { from: 2 }).problems.map(p => p.message)).toEqual(['steps 2 to 1: the log has steps 1 to 1, and from is at most to']);
    });

    it('starts a fork\'s tests at its fork point, and says it comes from a fork', () => {
        const g = story([confirm(1, { origin: 'invocation' }), confirm(2, { changes: [], transition: undefined, events: [] })], [customer, order('o-1', 'confirmed')], { parent: { name: 'orders', step: 1 } });
        const { document } = acceptanceTests(g, { model: commands });
        expect(document!.source).toMatchObject({ from: 2, to: 2, parent: { name: 'orders', step: 1 } });
    });

    it('exports an exact step around inexact ones: its given computed back, what a later inexact step may have set not known', () => {
        const touch = (step: number, more: Obj = {}) => ({ step, at: '2026-03-02T09:30:00Z', kind: 'command', outcome: 'accepted', about: { $ref: 'Order', id: 'o-1' }, operation: 'Touch an order', command: { name: 'TouchOrder' }, exact: false, changes: [{ target: { $ref: 'Order', id: 'o-1' }, path: 'touchedAt', to: '2026-03-02T09:30:00Z' }], ...more });
        // an inexact step before: not exported; the exact one after it is, from the individuals back
        const before = acceptanceTests(story([touch(1, { at: '2026-03-02T08:00:00Z' }), confirm(2)], [customer, order('o-1', 'confirmed', { touchedAt: '2026-03-02T08:00:00Z' })]), { model: commands, from: 1 });
        expect((before.document!.tests as Obj[]).map(t => t.steps[0].step)).toEqual([2]);
        expect((before.document!.tests as Obj[])[0].given).toMatchObject({ complete: false, individuals: [customer, order('o-1', 'draft', { touchedAt: '2026-03-02T08:00:00Z', confirmedAt: null })] });
        expect((before.document!.tests as Obj[])[0].given.notKnown).toBeUndefined();
        // an inexact step after: the slots of its instance it does not list, and those it lists without their from, are not known
        const after = acceptanceTests(story([confirm(1), touch(2)], [customer, order('o-1', 'confirmed', { touchedAt: '2026-03-02T09:30:00Z' })]), { model: commands, from: 1, wholeState: true });
        const given = (after.document!.tests as Obj[])[0].given;
        expect(given.complete).toBe(false);
        expect(given.notKnown.map((n: Obj) => n.path).sort()).toEqual(['confirmedAt', 'customer', 'status', 'touchedAt']);
        expect(after.problems.map(p => p.message)).toContain('the state before step 1 is not known exactly: 4 slot(s) a later inexact step may have set');
        expect(validateAcceptance(after.document)).toEqual([]);
    });

    it('reads from the model what a later inexact step may have set: its sets, its transitions\' state field, what the services it calls set', () => {
        const model = {
            modules: [{
                definitions: {
                    enums: [{ kind: 'enum', name: 'OrderStatus', values: [{ name: 'draft' }, { name: 'confirmed' }, { name: 'cancelled' }] }],
                    aggregates: [{
                        kind: 'aggregate', name: 'Order',
                        fields: [{ name: 'status', type: 'OrderStatus' }, { name: 'cancelledAt', type: 'datetime' }, { name: 'note', type: 'string' }],
                        stateMachines: [{ name: 'OrderLifecycle', states: [{ name: 'draft' }, { name: 'confirmed' }, { name: 'cancelled' }], transitions: [{ from: 'draft', to: 'cancelled', on: 'Cancel an order' }] }],
                        operations: [{ name: 'Cancel an order', trigger: { command: 'CancelOrder' }, detail: [{ kind: 'sets', type: 'Order', assignments: [{ field: 'cancelledAt' }] }, { kind: 'serviceCall', path: 'StockService.restock' }] }],
                    }],
                    entities: [{ kind: 'entity', name: 'Product', fields: [{ name: 'stockQuantity', type: 'int' }, { name: 'name', type: 'string' }], operations: [{ name: 'increase', detail: [{ kind: 'sets', type: 'Product', assignments: [{ field: 'stockQuantity' }] }] }] }],
                    services: [{ kind: 'domain-service', name: 'StockService', operations: [{ name: 'restock', detail: [{ kind: 'foreach', body: [{ kind: 'serviceCall', path: 'Product.increase' }] }] }] }],
                    commands: [{ kind: 'command', name: 'ConfirmOrder', identity: { name: 'orderId', type: 'uuid' } }, { kind: 'command', name: 'CancelOrder', identity: { name: 'orderId', type: 'uuid' } }],
                },
            }],
        };
        const cancel = { step: 2, at: '2026-03-02T09:30:00Z', kind: 'command', outcome: 'accepted', about: { $ref: 'Order', id: 'o-1' }, operation: 'Cancel an order', command: { name: 'CancelOrder' }, exact: false, changes: [{ target: { $ref: 'Order', id: 'o-1' }, path: 'status', from: 'confirmed', to: 'cancelled' }] };
        const products = [{ $entity: 'Product', $id: 'p-1', name: 'Kestrel Scarf', stockQuantity: 3 }, { $entity: 'Product', $id: 'p-2', name: 'Oak Candle', stockQuantity: 5 }];
        const g = story([confirm(1), cancel], [customer, order('o-1', 'cancelled', { confirmedAt: '2026-03-02T09:00:00Z', cancelledAt: '2026-03-02T09:30:00Z', note: null }), ...products]);
        const given = (acceptanceTests(g, { model, from: 1, to: 1, wholeState: true }).document!.tests as Obj[])[0].given;
        // the order's cancelledAt, every product's stock (the log does not say which); not the status it logged, not the note nothing sets
        expect(given.notKnown.map((n: Obj) => `${n.target.$ref}:${n.target.id} ${n.path}`).sort()).toEqual(['Order:o-1 cancelledAt', 'Product:p-1 stockQuantity', 'Product:p-2 stockQuantity']);
        expect(given.complete).toBe(false);
        // a step that logs its transition and no change: the state field is known, and put back to the transition's from
        const logged = { ...cancel, transition: { machine: 'OrderLifecycle', from: 'confirmed', to: 'cancelled' }, changes: [] };
        const g2 = story([confirm(1), logged], [customer, order('o-1', 'cancelled', { confirmedAt: '2026-03-02T09:00:00Z', cancelledAt: '2026-03-02T09:30:00Z', note: null }), ...products]);
        const given2 = (acceptanceTests(g2, { model, from: 1, to: 1, wholeState: true }).document!.tests as Obj[])[0].given;
        expect(given2.individuals.find((i: Obj) => i.$entity === 'Order').status).toBe('draft');
        expect(given2.notKnown.map((n: Obj) => `${n.target.$ref}:${n.target.id} ${n.path}`).sort()).toEqual(['Order:o-1 cancelledAt', 'Product:p-1 stockQuantity', 'Product:p-2 stockQuantity']);
    });

    it('takes the state from the caller for speed, and writes the same document with it or without it', () => {
        const g = story([confirm(1), confirm(2, { changes: [], transition: undefined, events: [] })], [customer, order('o-1', 'confirmed', { confirmedAt: '2026-03-02T09:00:00Z' })]);
        const without = acceptanceTests(g, { model: commands, from: 1 });
        const states: Record<number, Obj[]> = { 0: [customer, order('o-1', 'draft', { confirmedAt: null })], 1: [customer, order('o-1', 'confirmed', { confirmedAt: '2026-03-02T09:00:00Z' })] };
        const withState = acceptanceTests(g, { model: commands, from: 1, stateAt: k => ({ individuals: states[k] }) });
        expect(JSON.stringify(withState.document)).toBe(JSON.stringify(without.document));
        expect(withState.problems).toEqual(without.problems);
    });

    it('gives what each stub answered, and asserts only the call', () => {
        const pay = {
            step: 1,
            at: '2026-03-02T09:00:00Z',
            kind: 'command',
            origin: 'invocation',
            outcome: 'accepted',
            about: { $ref: 'Order', id: 'o-1' },
            operation: 'Price an order',
            command: { name: 'PriceOrder', arguments: { orderId: 'o-1' } },
            calls: [
                { target: 'Pricing.quote', arguments: { orderId: 'o-1', at: '2026-03-02T09:00:00Z' }, result: { amount: 42, quotedAt: '2026-03-02T08:59:00Z', ref: 'q-7' }, stub: 'Pricing.quote' },
                { target: 'Audit.record', arguments: { orderId: 'o-1' }, stub: 'Audit.record' },
            ],
            changes: [
                { target: { $ref: 'Order', id: 'o-1' }, path: 'quote', from: null, to: { amount: 42, quotedAt: '2026-03-02T08:59:00Z', ref: 'q-7' }, by: 'Pricing.quote' },
            ],
        };
        const stubs = [{ operation: 'Pricing.quote', author: 'agent', file: 'orders.stubs/Pricing.quote.ts', sha256: 'b'.repeat(64) }, { operation: 'Audit.record', author: 'default' }];
        const { document } = acceptanceTests(story([pay], [customer, order('o-1', 'confirmed', { quote: { amount: 42, quotedAt: '2026-03-02T08:59:00Z', ref: 'q-7' } })], { stubs }), { model: commands, from: 1 });
        const test = (document!.tests as Obj[])[0];
        // the result is given; the then lists the calls by target and arguments, and what the model made of the result literally
        expect(test.given.answers).toEqual([{ target: 'Pricing.quote', arguments: { orderId: 'o-1', at: { $now: '+0s' } }, result: { amount: 42, quotedAt: '2026-03-02T08:59:00Z', ref: 'q-7' } }]);
        expect(test.steps[0].then.calls).toEqual([{ target: 'Pricing.quote', arguments: { orderId: 'o-1', at: { $now: '+0s' } } }, { target: 'Audit.record', arguments: { orderId: 'o-1' } }]);
        expect(test.steps[0].then.changes[0].to).toEqual({ amount: 42, quotedAt: '2026-03-02T08:59:00Z', ref: 'q-7' });
        // the document's stubs are the written ones that acted
        expect(document!.stubs).toEqual([stubs[0]]);
        // two versions of one stub: the default answered the history, the written one this step, named by its digest
        const both = [{ operation: 'Pricing.quote', author: 'default' }, stubs[0], { operation: 'Audit.record', author: 'default' }];
        const versioned = { ...pay, calls: [{ ...pay.calls[0], stubSha256: 'b'.repeat(64) }, pay.calls[1]] };
        expect(acceptanceTests(story([versioned], [customer, order('o-1', 'confirmed', { quote: { amount: 42, quotedAt: '2026-03-02T08:59:00Z', ref: 'q-7' } })], { stubs: both }), { model: commands, from: 1 }).document!.stubs).toEqual([stubs[0]]);
        const byDefault = { ...pay, calls: [{ ...pay.calls[0] }, pay.calls[1]] };
        expect(acceptanceTests(story([byDefault], [customer, order('o-1', 'confirmed')], { stubs: both }), { model: commands, from: 1 }).document!.stubs).toBeUndefined();
        expect(validateAcceptance(document)).toEqual([]);
    });
});

describe('the rules of the document', () => {
    const base = () => acceptanceTests(generation, { model }).document as Obj;
    const rule = (doc: Obj) => validateAcceptance(doc).filter(d => d.source === 'document').map(d => `${d.severity} ${d.code} ${d.message}`);

    it('keeps the outcome and what goes with it together', () => {
        const doc = base();
        doc.tests[0].steps[0].then.changes = [{ target: { $ref: 'Order', id: 'o-1' }, path: 'status', from: 'draft', to: 'confirmed' }];
        doc.tests[1].steps[0].then.rejection = { kind: 'precondition', precondition: 'p' };
        doc.tests[2].steps[0].then.outcome = 'rejected';
        doc.tests[2].steps[0].then.rejection = { kind: 'invariant', invariant: 'i', reason: 'the interpreter\'s words' };
        delete doc.tests[2].steps[0].then.transitions;
        delete doc.tests[2].steps[0].then.changes;
        expect(rule(doc)).toEqual([
            'error ACC-OUTCOME /tests/0/steps/0/then/changes is on a rejected step: a refused command changes nothing',
            'error ACC-OUTCOME /tests/1/steps/0/then/rejection is on a step whose outcome is accepted: a rejection is on a rejected step',
            'error ACC-OUTCOME /tests/2/steps/0/then/rejection/reason is on a rejection of kind invariant: only a precondition\'s reason is the model\'s (its rejects text); the others are the interpreter\'s words, never asserted',
        ]);
    });

    it('keeps placeholders out of the given and out of what a reader gives, and steps in order', () => {
        const doc = base();
        doc.tests[0].given.individuals[0].name = { $bind: 'x' };
        doc.tests[1].steps[0].when.arguments.paymentId = { $bind: 'payment9' };
        doc.tests[2].steps[0].step = 40;
        doc.tests[2].given.notKnown = [{ target: { $ref: 'Order', id: 'o-1' }, path: 'status' }];
        doc.tests[2].given.complete = true;
        doc.tests[2].steps[0].then.causes = [{ step: 41, when: { command: 'X', arguments: {} }, then: { outcome: 'accepted' } }];
        expect(rule(doc)).toEqual([
            'error ACC-BIND /tests/0/given/individuals/0/name is a placeholder in the given: the given is a state, written with literal values',
            'error ACC-BIND /tests/1/steps/0/when/arguments/paymentId names payment9, which no then before it binds: a drawn identity is bound where it first appears, in a then',
            'error ACC-COMPLETE /tests/2/given/notKnown names slots whose value is not known, and the given says it is complete',
            'error ACC-STEP /tests/2/steps/0/step is 40, outside the steps the source exports (28 to 30)',
            'error ACC-QUIET /tests/2/steps/0/then/causes lists steps the agenda ran, and the when neither runs until quiet nor runs until an instant: set runUntilQuiet',
            'error ACC-STEP /tests/2/steps/0/then/causes/0/step is 41, outside the steps the source exports (28 to 30)',
        ]);
    });

    it('checks the shape with the schema: a placeholder has one member, an offset is signed', () => {
        const doc = base();
        doc.tests[1].steps[0].then.events[0].payload.capturedAt = { $now: '2d' };
        expect(messages(validateAcceptance(doc)).join('\n')).toMatch(/SCHEMA/);
    });
});

describe('specy tests', () => {
    it('writes next to the generation by default, YAML when asked, and to stdout with -', async () => {
        const copy = join(work, 'run.generation.json');
        writeFileSync(copy, JSON.stringify({ ...generation, model: { ...generation.model, file: ordersDomain } }, null, 2));
        const r = await tests({ generation: copy });
        expect(r.code, r.stderr).toBe(0);
        const written = JSON.parse(readFileSync(join(work, 'run.acceptance.json'), 'utf8'));
        expect(written.source).toMatchObject({ generation: 'run.generation.json', from: 28, to: 30 });
        expect(written.model.file).toBe(relative(work, ordersDomain).split(sep).join('/'));
        const yaml = await tests({ generation: copy, out: 'run.acceptance.yaml', sequence: true });
        expect(yaml.code, yaml.stderr).toBe(0);
        expect(yamlParse(readFileSync(join(work, 'run.acceptance.yaml'), 'utf8')).tests).toHaveLength(1);
        const stdout = await tests({ generation: copy, out: '-', from: '29', to: '29' });
        expect(stdout.code).toBe(0);
        expect(JSON.parse(stdout.stdout).tests.map((t: Obj) => t.name)).toEqual(['Capture a payment: accepted']);
    }, TIMEOUT);

    it('names the steps it cannot run again, writes nothing when none is left, and refuses what is no generation', async () => {
        const r = await tests({ generation: checkout, from: '27', to: '28', out: '-' });
        expect(r.code, r.stderr).toBe(0);
        expect(r.stderr).toMatch(/warning: step 27 is not exact/);
        expect(JSON.parse(r.stdout).tests.map((t: Obj) => t.steps[0].step)).toEqual([28]);
        const none = await tests({ generation: checkout, from: '1', to: '27', out: '-' });
        expect(none.code).toBe(1);
        expect(none.stderr).toMatch(/hold no exact command or event to export/);
        expect(none.stdout).toBe('');
        expect((await tests({ generation: committed })).stderr).toMatch(/is not a generation/);
        expect((await tests({ generation: 'nowhere.generation.json' })).code).toBe(2);
        expect((await tests({ generation: checkout, from: 'x' })).stderr).toMatch(/--from "x" is not a step number/);
    }, TIMEOUT);
});
