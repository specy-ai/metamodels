/**
 * The language of operation semantics (parser 2.1.0), on the fictional lending
 * library of examples/conformance/lending.domain: a precondition's `raising`, a
 * reaction's argument map, a read-only entity's source entity, map and refresh
 * clause, a transition's events, a decimal's scale. Each parses into the parsed
 * form, prints back, and is checked where the grammar cannot.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { codecFor, read, write } from '../src/formats/index.js';
import { jsonDiff } from '../src/formats/kit/text.js';

const TIMEOUT = 120_000; // a loaded shared machine: parsing and spawning take seconds there
const file = resolve(import.meta.dirname, '../../../../examples/conformance/lending.domain');
const lending = readFileSync(file, 'utf8');

type Node = Record<string, any>;

async function diagnostics(text: string) {
    const r = await read({ text, fileName: 'lending.domain' });
    return r.diagnostics.map(d => `[${d.severity}] ${d.message}`);
}

const edit = (...edits: [string, string][]) => edits.reduce((t, [from, to]) => {
    expect(t, `the example holds ${JSON.stringify(from)}`).toContain(from);
    return t.replace(from, to);
}, lending);

async function model(text = lending): Promise<Node> {
    const r = await read({ text, fileName: 'lending.domain' });
    expect(r.diagnostics.filter(d => d.severity === 'error').map(d => d.message)).toEqual([]);
    return r.model as Node;
}

const definitions = (m: Node) => m.organizations[0].contexts.flatMap((c: Node) => c.modules.flatMap((mod: Node) => Object.values(mod.definitions).flat())) as Node[];
const named = (m: Node, name: string) => definitions(m).find(d => d.name === name)!;

describe('the language of operation semantics, in the parsed form', () => {
    it('reads the example clean', async () => {
        expect(await diagnostics(lending)).toEqual([]);
    }, TIMEOUT);

    it('records the error event a precondition raises', async () => {
        const lend = named(await model(), 'Loan').operations.find((o: Node) => o.name === 'Lend a book');
        expect(lend.detail.find((c: Node) => c.kind === 'precondition')).toMatchObject({ name: 'bookIsLendable', reason: 'This copy is for reading in the library only', raising: 'LoanRefused' });
    }, TIMEOUT);

    it('records a reaction\'s argument map', async () => {
        expect(named(await model(), 'RemindOnOverdue')).toMatchObject({
            effects: 'RemindReader',
            arguments: [{ field: 'loanId', value: { path: 'event.loanId' } }, { field: 'h', value: { kind: 'number', value: '9' } }],
        });
    }, TIMEOUT);

    it('records a read-only entity\'s source entity, its map and its refresh', async () => {
        const m = await model();
        expect(named(m, 'ListedBook')).toMatchObject({
            sourcedFrom: 'Circulation',
            sourceEntity: 'Book',
            sourceMap: [{ slot: 'title', field: 'name' }, { slot: 'location', field: 'shelf' }],
            syncedVia: 'asynchronous-projection',
            refresh: { mode: 'every', schedule: '0 6 * * *' },
        });
        expect(named(m, 'ShelfLabel').refresh).toEqual({ mode: 'on-change' });
        expect(named(m, 'BookOnLoan')).toMatchObject({ sourcedFrom: 'Circulation', sourceEntity: 'Loan', syncedVia: 'synchronous-query' });
        expect(named(m, 'BookOnLoan').refresh).toBeUndefined();
    }, TIMEOUT);

    it('records the events of a transition', async () => {
        const machine = named(await model(), 'Loan').stateMachines[0];
        expect(machine.transitions.find((t: Node) => t.from === 'open' && t.to === 'overdue').emits).toEqual([
            { kind: 'emits', event: 'LoanWentOverdue', assignments: [{ field: 'loanId', value: { path: 'Loan.id' } }, { field: 'readerId', value: { path: 'Loan.readerId' } }] },
        ]);
    }, TIMEOUT);

    it('keeps a decimal\'s scale among its constraints', async () => {
        expect(named(await model(), 'Book').fields.find((f: Node) => f.name === 'fee').constraints).toEqual(['min(0)', 'scale(2)']);
    }, TIMEOUT);

    it('round-trips through JSON, YAML and Markdown', async () => {
        const a = await read({ text: lending, fileName: 'lending.domain' });
        for (const format of ['json', 'yaml', 'markdown'] as const) {
            const text = write(codecFor('domain'), a.model, format);
            const b = await read({ text, fileName: `lending.domain.${format === 'markdown' ? 'md' : format}` });
            expect(b.diagnostics.filter(d => d.severity === 'error').map(d => d.message), format).toEqual([]);
            expect(jsonDiff(a.model, b.model), format).toEqual([]);
        }
    }, TIMEOUT);
});

describe('the domain-model schema, as strict as the grammar', () => {
    it('requires an invariant\'s enforcement, scoped or standalone', async () => {
        const a = await read({ text: lending, fileName: 'lending.domain' });
        const doc = JSON.parse(write(codecFor('domain'), a.model, 'json'));
        const loan = doc.organizations[0].contexts[0].modules[0].definitions.entities.find((e: Node) => e.name === 'Loan');
        delete loan.invariants[0].enforcement;
        const r = await read({ text: JSON.stringify(doc), fileName: 'lending.domain.json' });
        expect(r.diagnostics.filter(d => d.severity === 'error').map(d => d.message)).toEqual([expect.stringMatching(/invariants\/0 must have required property 'enforcement'/)]);
        const standalone = await read({ text: JSON.stringify({ $schema: doc.$schema, modules: [{ name: 'M', definitions: { invariants: [{ kind: 'invariant', name: 'Positive', on: 'Book', must: { path: 'x' } }] } }] }), fileName: 'm.domain.json' });
        expect(standalone.diagnostics.filter(d => d.severity === 'error').map(d => d.message)).toContainEqual(expect.stringMatching(/must have required property 'enforcement'/));
    }, TIMEOUT);
});

describe('the language of operation semantics, checked where the grammar cannot', () => {
    it('raising names an error event', async () => {
        expect(await diagnostics(edit(['raising LoanRefused', 'raising BookLent']))).toEqual([
            '[error] BookLent is an event: a precondition raises an error event (`error event BookLent { … }`).',
        ]);
    }, TIMEOUT);

    it('a reaction maps fields of its command, each once', async () => {
        expect(await diagnostics(edit(['h = 9', 'hour = 9']))).toEqual(['[error] RemindReader has no field hour (commandId, loanId, h).']);
        expect(await diagnostics(edit(['h = 9', 'loanId = event.readerId']))).toEqual(['[error] loanId is mapped twice: a field of the command takes one value.']);
    }, TIMEOUT);

    it('a source entity is one of the source context\'s, and the map names slots and source fields', async () => {
        expect(await diagnostics(edit(['sourced-from Circulation.Book { title', 'sourced-from Circulation.Volume { title']))).toEqual([
            '[error] Circulation declares no entity or aggregate Volume (Book, Loan): a read-only entity copies one of the source context\'s own.',
        ]);
        expect(await diagnostics(edit(['location = shelf', 'place = shelf']))).toEqual([
            '[error] ListedBook has no slot place: the map names the read-only entity\'s own fields, then the source field each takes (id, title, location, lendable).',
        ]);
        expect(await diagnostics(edit(['location = shelf', 'location = aisle']))).toEqual([
            '[error] Circulation.Book has no field aisle: location takes a field of the source (id, name, shelf, lendable, fee).',
        ]);
        expect(await diagnostics(edit(['location = shelf', 'title = shelf']))).toEqual(['[error] title is mapped twice: a slot takes one field of the source.']);
        // a source this file does not declare is not checked here
        expect(await diagnostics(edit(['sourced-from Circulation.Book { title', 'sourced-from Archive.Volume { title']))).toEqual([]);
    }, TIMEOUT);

    it('a refresh clause belongs to an asynchronous projection, and a schedule is a cron expression', async () => {
        expect(await diagnostics(edit(['synced-via synchronous-query', 'synced-via synchronous-query on change']))).toEqual([
            '[error] A refresh clause says when a local copy is refreshed, and `synced-via synchronous-query` keeps no copy: refresh only an asynchronous projection.',
        ]);
        expect(await diagnostics(edit(['every "0 6 * * *"', 'every "daily"']))).toEqual([
            '[warning] "daily" is not a cron expression of five fields (minute hour day month weekday), or six with the seconds first.',
        ]);
    }, TIMEOUT);

    it('scale applies to a decimal field and counts decimals', async () => {
        expect(await diagnostics(edit(['shelf : string', 'shelf : string scale(2)']))).toEqual(['[error] scale applies to a decimal field, and shelf is string.']);
        expect(await diagnostics(edit(['fee : decimal min(0) scale(2)', 'fee : decimal min(0) scale(1.5)']))).toEqual(['[error] scale(1.5) counts decimals: a whole number, 0 or more.']);
    }, TIMEOUT);
});

describe('advisories: names that resolve to nothing, types no file declares', () => {
    const roster = (extra = '') => `organization Clubhouse :: "A fictional chess club" {
    context Tournaments (tour) {
        module Entries {
            enum EntryStatus {
                registered
                withdrawn
            }
            value Rating {
                fields {
                    points : int
                }
            }
            entity Entry {
                identity id : uuid
                fields {
                    status : EntryStatus default("registered")
                    seat : int
                    rating : Rating
                    ${extra}
                }
                operations {
                    "Withdraw an entry" on WithdrawEntry {
                        unsafe
                        resolves Entry from withdrawEntry.entryId
                        sets Entry {
                            status = withdrawn
                            seat = 0
                        }
                    }
                }
            }
            aggregate Round :: "One round of a tournament: its entries, by reference" {
                identity id : uuid
                fields {
                    number : int
                }
                references {
                    entries : Entry 0..n
                }
                invariants {
                    seatsDiffer :: "Two entries never share a seat" {
                        every e in entries { not exists f in entries where f != e and f.seat = e.seat }
                        enforcement alert
                    }
                }
            }
            command WithdrawEntry {
                identity entryId : uuid
                fields { }
            }
        }
    }
}
`;
    const warnings = async (text: string, siblings?: { fileName: string; text: string }[]) =>
        (await read({ text, fileName: 'club/roster.domain', siblings })).diagnostics.filter(d => d.severity === 'warning').map(d => d.message);

    it('reads the binders, bindings, parameters, enum members and fields a rule names', async () => {
        expect(await warnings(roster())).toEqual([]);
    }, TIMEOUT);

    it('says when a one-segment name names nothing: a bare name is never a text', async () => {
        const text = roster().replace('seat = 0', 'seat = vacantSeat');
        expect(await warnings(text)).toEqual(['vacantSeat names nothing in this model: no field, reference, parameter, variable, enum member or definition of that name. Write it in quotes if it is a text.']);
        // between quotes, it is a text
        expect(await warnings(roster('note : string optional').replace('seat = 0', 'note = "vacantSeat"'))).toEqual([]);
    }, TIMEOUT);

    it('tells an aggregate\'s unnamed child collection, read by a derived name, from a name that names nothing', async () => {
        const shelf = (rule: string, references = '') => `module Library {
    aggregate Shelf {
        identity id : uuid
        fields {
            label : string
        }
        entities { Book }
        ${references}
        invariants {
            fewBooks :: "A shelf holds a few books" {
                ${rule}
                enforcement alert
            }
        }
    }
    entity Book {
        identity id : uuid
        fields {
            title : string
        }
    }
}
`;
        expect(await warnings(shelf('count(books) <= 3'))).toEqual([
            'books is Shelf\'s unnamed Book collection, read by a derived name: a reference to the child names it (references { books : Book 0..n }).',
        ]);
        expect(await warnings(shelf('count(Book) <= 3'))).toEqual([]);
        // a reference names the collection: its name is the model's
        expect(await warnings(shelf('count(books) <= 3', 'references {\n            books : Book 0..n\n        }'))).toEqual([]);
        expect(await warnings(shelf('count(distinctThings) <= 3'))).toEqual([
            'distinctThings names nothing in this model: no field, reference, parameter, variable, enum member or definition of that name. Write it in quotes if it is a text.',
        ]);
    }, TIMEOUT);

    it('reads the collection a quantifier ranges over: the loans of a loan name nothing', async () => {
        const quantified = lending.replace('dueAt <= lentAt + 6w', 'every d in loans { d.dueAt <= d.lentAt + 6w }');
        expect(await warnings(quantified)).toEqual(['loans names nothing in this model: no field, reference, parameter, variable, enum member or definition of that name. Write it in quotes if it is a text.']);
        for (const rule of ['exists e in waiting where e.seat > 0', 'not exists e in waiting', 'every e in waiting { e.seat > 0 }']) {
            expect(await warnings(roster().replace('every e in entries { not exists f in entries where f != e and f.seat = e.seat }', rule)), rule).toEqual([
                'waiting names nothing in this model: no field, reference, parameter, variable, enum member or definition of that name. Write it in quotes if it is a text.',
            ]);
        }
    }, TIMEOUT);

    it('offers the derived name of a child collection in its aggregate\'s own rules only', async () => {
        const library = (elsewhere: string) => `module Library {
    aggregate Shelf {
        identity id : uuid
        fields {
            label : string
        }
        entities { Book }
        invariants {
            fewBooks :: "A shelf holds a few books" {
                every b in books { b.title != "" }
                enforcement alert
            }
        }
    }
    entity Book {
        identity id : uuid
        fields {
            title : string
        }
    }
    entity Reader {
        identity id : uuid
        fields {
            name : string
        }
        invariants {
            reads :: "A reader reads" {
                ${elsewhere}
                enforcement alert
            }
        }
    }
    invariant ShelvesHoldBooks :: "A shelf holds at least a book" {
        on Shelf
        must { count(books) > 0 }
        enforcement alert
    }
}
`;
        const hint = 'books is Shelf\'s unnamed Book collection, read by a derived name: a reference to the child names it (references { books : Book 0..n }).';
        expect(await warnings(library('name != ""'))).toEqual([hint, hint]);
        // on another entity the name is out of scope: it names nothing there
        expect(await warnings(library('count(books) > 0'))).toEqual([hint, 'books names nothing in this model: no field, reference, parameter, variable, enum member or definition of that name. Write it in quotes if it is a text.', hint]);
    }, TIMEOUT);

    it('reads an agreement\'s population by another spelling as its participant, and says so', async () => {
        const club = roster().replace(`            command WithdrawEntry {`, `            entity Board {
                identity id : uuid
                fields {
                    seat : int
                }
            }
            agreement SeatsOnBoards :: "Every seat is on a board" {
                participants { Entry, Board }
                predicate {
                    every e in AllEntries { exists b in Board where b.seat = e.seat } and every x in Tables { x.seat > 0 }
                }
                reconciliation Seating {
                    trigger event EntryWithdrawn
                    detection query
                    compensation { WithdrawEntry }
                }
            }
            command WithdrawEntry {`);
        expect(await warnings(club.replace('every e in AllEntries', 'every e in Entries'))).toContainEqual(
            // the module is named Entries too: a module's name is no value a rule reads
            'Entries names the population of Entry by another spelling: an agreement names a population by its participant\'s name, Entry.',
        );
        expect(await warnings(club)).toEqual([
            'AllEntries names the population of Entry by another spelling: an agreement names a population by its participant\'s name, Entry.',
            'Tables names nothing in this model: no field, reference, parameter, variable, enum member or definition of that name. Write it in quotes if it is a text.',
        ]);
    }, TIMEOUT);

    it('says when a type is declared by no file of the model, once per type', async () => {
        expect(await warnings(roster('board : BoardId\n                    previousBoard : BoardId optional'))).toEqual([
            'BoardId is declared by no file of the model (used 2 times in this file): declare it (a value type, an enum, an entity), or type the field with a primitive type.',
        ]);
        // a type the organization's other file declares
        const kernel = { fileName: 'club/shared.domain', text: 'context Shared :: "Types the club\'s contexts share" {\n    module Kernel {\n        value BoardId {\n            fields {\n                number : int\n            }\n        }\n    }\n}\n' };
        expect(await warnings(roster('board : BoardId'), [kernel])).toEqual([]);
    }, TIMEOUT);
});

describe('an event about an entity carries a field that designates it', () => {
    const club = (identity: string, fields: string) => `module Clubs {
    value Licence {
        fields {
            code : string
        }
    }
    entity Club {
        identity ${identity}
        fields {
            title : string
        }
    }
    event ClubRenamed {
        about Club
        fields {
            ${fields}
        }
    }
}
`;
    const advice = async (text: string) => (await read({ text, fileName: 'clubs.domain' })).diagnostics.filter(d => /carries no field referencing/.test(d.message)).map(d => d.message);

    it('reads <entity>Id, <entity> and the identity\'s name, and a value-typed identity\'s own name', async () => {
        expect(await advice(club('id : uuid', 'clubId : uuid'))).toEqual([]);
        expect(await advice(club('code : string', 'clubCode : string'))).toEqual([]);
        expect(await advice(club('number : int', 'clubNumber : int'))).toEqual([]);
        expect(await advice(club('licence : Licence', 'licence : Licence'))).toEqual([]);
        // the event declares about Club: a field named as its identity, with its type, is that club's, whatever the type
        expect(await advice(club('number : int', 'number : int'))).toEqual([]);
        expect((await advice(club('number : int', 'number : string')))[0]).toMatch(/expected something like `clubNumber`/);
    }, TIMEOUT);

    it('reads the identity of the entity of the event\'s own context, when two contexts declare one', async () => {
        const two = (fields: string) => `organization Leagues :: "A fictional league" {
    context Archive (arc) {
        module Paths {
            value Path {
                fields {
                    text : string
                }
            }
            entity Upload {
                identity path : Path
                fields {
                    size : int
                }
            }
        }
    }
    context Results (res) {
        module Files {
            entity Upload {
                identity id : uuid
                fields {
                    size : int
                }
            }
            event UploadReceived {
                about Upload
                fields {
                    ${fields}
                }
            }
        }
    }
}
`;
        // Results' Upload is identified by a uuid: the other context's value-typed path does not designate it
        expect((await advice(two('path : Path')))[0]).toMatch(/is about Upload but carries no field referencing its identifier \(expected something like `uploadId`\)/);
        expect(await advice(two('uploadId : uuid'))).toEqual([]);
    }, TIMEOUT);

    it('suggests the spelling the identity\'s name gives', async () => {
        expect(await advice(club('code : string', 'title : string'))).toEqual([
            'Event "ClubRenamed" is about Club but carries no field referencing its identifier (expected something like `clubCode`). The fact cannot be correlated back to the Club it happened to.',
        ]);
        expect((await advice(club('id : uuid', 'title : string')))[0]).toMatch(/expected something like `clubId`/);
    }, TIMEOUT);
});

describe('the files of one organization, as one model', () => {
    const repo = resolve(import.meta.dirname, '../../../..');
    const rideNow = resolve(repo, 'examples/ride-now');

    it('merges the organization\'s files, a shared kernel among its contexts', async () => {
        const { mergeDomains } = await import('../src/cli/domain-model.js');
        const models = [];
        for (const f of ['payment.domain', 'shared.domain', 'rider-management.domain']) {
            const r = await read({ text: readFileSync(resolve(rideNow, f), 'utf8'), fileName: f });
            models.push(r.model as Node);
        }
        const one = mergeDomains(models as never) as Node;
        expect(one.organizations.map((o: Node) => o.name)).toEqual(['RideNow']);
        expect(one.organizations[0].contexts.map((c: Node) => c.name)).toEqual(['Payment', 'RiderManagement', 'Shared']);
        expect(one.contexts).toBeUndefined();
        expect(mergeDomains([models[0]] as never)).toBe(models[0]);
    }, TIMEOUT);

    it('specy-domain parse takes the files of one organization and writes one model', async () => {
        const { spawnSync } = await import('node:child_process');
        const cli = resolve(import.meta.dirname, '../out/cli/index.js');
        const r = spawnSync(process.execPath, [cli, 'parse', 'shared.domain', 'payment.domain', 'ride-management.domain'], { cwd: rideNow, encoding: 'utf8' });
        expect(r.status, r.stderr).toBe(0);
        const doc = JSON.parse(r.stdout);
        expect(doc.organizations[0].contexts.map((c: Node) => c.name)).toEqual(['Payment', 'RideManagement', 'Shared']);
    }, TIMEOUT);

    it('specy validate reads a file with the other files of its organization', async () => {
        const { spawnSync } = await import('node:child_process');
        const cli = resolve(import.meta.dirname, '../out/cli/specy.js');
        const r = spawnSync(process.execPath, [cli, 'validate', 'payment.domain'], { cwd: rideNow, encoding: 'utf8' });
        expect(r.status, r.stdout + r.stderr).toBe(0);
        // Amount is declared in shared.domain, beside it
        expect(r.stdout + r.stderr).not.toMatch(/declared by no file/);
    }, TIMEOUT);
});

describe('a transition\'s on, naming the command an operation handles', () => {
    it('parses, keeps the name, and prints it back bare', async () => {
        const text = lending.replace('open --> returned on "Return a book"', 'open --> returned on ReturnBook');
        const a = await read({ text, fileName: 'lending.domain' });
        expect(a.diagnostics.filter(d => d.severity === 'error').map(d => d.message)).toEqual([]);
        const machine = named(a.model as Node, 'Loan').stateMachines[0];
        expect(machine.transitions.find((t: Node) => t.from === 'open' && t.to === 'returned').on).toBe('ReturnBook');
        const b = await read({ text: write(codecFor('domain'), a.model, 'json'), fileName: 'lending.domain.json' });
        expect(b.dsl).toContain('open --> returned on ReturnBook');
        expect(jsonDiff(a.model, b.model)).toEqual([]);
    }, TIMEOUT);
});
