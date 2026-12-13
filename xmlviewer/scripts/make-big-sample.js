'use strict';
// Writes a ~5 MB goAML-like report (made-up data, nested like the public goAML XML report format) for the timing checks
// (npm run sample; test/smoke.js makes its own copy in a temp folder): about 1,900 transactions
// (report/transaction/t_from_my_client/from_account/signatory/t_person, t_to/to_account/t_entity, …), with CDATA,
// attributes, a namespace prefix, entities and non-ASCII text. Deterministic (same output every run). Never committed
// (.gitignore): samples/big-report.xml.
// --attributes: a variant with attributes on most elements (9 of 10 opening tags get id, required and type), for the
// Attributes column's timings.
//   node scripts/make-big-sample.js [out.xml] [--transactions n] [--attributes]
const fs = require('fs');
const path = require('path');

const COUNTRIES = ['NL', 'US', 'DE', 'BA', 'HR', 'FR', 'IT', 'ES'];
const CITIES = ['SPRINGFIELD CENTRAL - A DELIBERATELY LONG DISTRICT NAME TO TEST WIDE VALUES IN THE COLUMN', 'Sarajevo', 'Zagreb', 'Ciudad Ejemplo', 'Austin', 'Frankfurt am Main'];
const FIRST = ['Robin', 'Amra', 'Alex', 'Sam', 'Lena', 'Lucía', 'José', 'Ana'];
const LAST = ['Item991Person', 'Primjerić', 'Example', 'Sample', 'Müller', 'Demo', 'Placeholder'];

function makeSample(n = 1900, { attributes = false } = {}) {
  let seed = 12345;
  const rnd = (k) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % k; };
  const pick = a => a[rnd(a.length)];
  const out = [];
  const w = (pad, s) => out.push(' '.repeat(pad) + s);
  const leaf = (pad, name, v) => w(pad, `<${name}>${v}</${name}>`);
  const address = (pad, type) => {
    w(pad, '<address>');
    leaf(pad + 2, 'address_type', type);
    leaf(pad + 2, 'address', `Example Street ${rnd(200)}, Floor ${rnd(9)}, Sample Plaza`);
    leaf(pad + 2, 'city', pick(CITIES));
    leaf(pad + 2, 'country_code', pick(COUNTRIES));
    leaf(pad + 2, 'state', 'EXAMPLE STATE');
    w(pad, '</address>');
  };
  const person = (pad, i) => {
    w(pad, '<t_person>');
    leaf(pad + 2, 'first_name', pick(FIRST));
    leaf(pad + 2, 'last_name', pick(LAST) + i);
    leaf(pad + 2, 'birthdate', `19${50 + rnd(50)}-0${1 + rnd(9)}-1${rnd(9)}T00:00:00+01:00`);
    leaf(pad + 2, 'passport_number', 'AUTO' + (100000 + rnd(900000)) + 'B0A' + i);
    leaf(pad + 2, 'passport_country', pick(COUNTRIES));
    w(pad + 2, '<addresses>');
    address(pad + 4, 1);
    w(pad + 2, '</addresses>');
    leaf(pad + 2, 'occupation', '<![CDATA[Owner & manager of a <small> business]]>');
    w(pad, '</t_person>');
  };
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push('<!-- goAML-like test report with made-up data, written by xmlviewer/scripts/make-big-sample.js -->');
  out.push('<report xmlns:ga="urn:example:report" ga:schema="5.0.1">');
  leaf(2, 'rentity_id', 1000);
  leaf(2, 'submission_code', 'E');
  leaf(2, 'report_code', 'STR');
  leaf(2, 'report_date', '2026-12-10T00:00:00+01:00');
  leaf(2, 'currency_code_local', 'EUR');
  leaf(2, 'reason', '<![CDATA[Multi-line reason:\n  1. structured deposits\n  2. "round" amounts & <many> transfers\n]]>');
  for (let i = 1; i <= n; i++) {
    const amount = (100 + rnd(90000)) + '.' + String(rnd(100)).padStart(2, '0');
    w(2, `<transaction ga:seq="${i}">`);
    leaf(4, 'transactionnumber', 'WD-' + (95820 + i));
    leaf(4, 'internal_ref_number', 'WD-' + (95820 + i));
    leaf(4, 'transaction_location', 'Branch ' + rnd(40) + ' &amp; online');
    leaf(4, 'transaction_description', `<![CDATA[Transfer ${i}: client said "rent & utilities" <monthly>]]>`);
    leaf(4, 'date_transaction', `2026-0${1 + rnd(9)}-${10 + rnd(18)}T09:00:00+01:00`);
    leaf(4, 'transmode_code', 11);
    leaf(4, 'amount_local', amount);
    w(4, '<t_from_my_client>');
    leaf(6, 'from_funds_code', 5);
    w(6, '<from_account>');
    leaf(8, 'institution_name', 'Example Bank');
    leaf(8, 'institution_code', 1000);
    leaf(8, 'account', 'ACC-' + (10000 + rnd(90000)) + '-EUR');
    leaf(8, 'currency_code', 'EUR');
    leaf(8, 'account_name', pick(FIRST) + ' ' + pick(LAST));
    leaf(8, 'personal_account_type', 'A');
    w(8, '<signatory>');
    leaf(10, 'is_primary', 'true');
    person(10, i);
    leaf(10, 'role', 'A');
    w(8, '</signatory>');
    leaf(8, 'status_code', 'A');
    w(6, '</from_account>');
    leaf(6, 'from_country', pick(COUNTRIES));
    w(4, '</t_from_my_client>');
    w(4, '<t_to>');
    leaf(6, 'to_funds_code', 6);
    w(6, '<to_account>');
    leaf(8, 'institution_name', 'Second Example Bank');
    leaf(8, 'swift', 'EXAMPXXXXXX');
    leaf(8, 'account', 'XX00' + (100000000000000000 + i));
    leaf(8, 'currency_code', 'EUR');
    w(8, '<t_entity>');
    leaf(10, 'name', `Example Company ${i} &amp; Sons Ltd`);
    leaf(10, 'incorporation_legal_form', 4);
    leaf(10, 'business', '<![CDATA[Import/export of goods]]>');
    w(10, '<addresses>');
    address(12, 2);
    w(10, '</addresses>');
    leaf(10, 'incorporation_country_code', pick(COUNTRIES));
    w(8, '</t_entity>');
    w(6, '</to_account>');
    leaf(6, 'to_country', pick(COUNTRIES));
    w(4, '</t_to>');
    w(2, '</transaction>');
  }
  out.push('</report>');
  const text = out.join('\n') + '\n';
  if (!attributes) return text;
  let k = 0;
  const TYPES = ['string', 'decimal', 'date', 'code'];
  return text.replace(/<([a-z_]+)>/g, (tag, name) => {
    k++;
    if (k % 10 === 0) return tag;
    return `<${name} id="n${k}" required="${k % 3 ? 'yes' : 'no'}" type="${TYPES[k % 4]}">`;
  });
}

module.exports = { makeSample };

if (require.main === module) {
  const args = process.argv.slice(2);
  const ni = args.indexOf('--transactions');
  const n = ni >= 0 ? Number(args.splice(ni, 2)[1]) : 1900;
  const ai = args.indexOf('--attributes');
  const attributes = ai >= 0;
  if (attributes) args.splice(ai, 1);
  const file = path.resolve(args[0] || path.join(__dirname, '..', 'samples', 'big-report.xml'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = makeSample(n, { attributes });
  fs.writeFileSync(file, text);
  console.log(`wrote ${file}: ${n} transactions${attributes ? ' (with attributes)' : ''}, ${(Buffer.byteLength(text) / 1048576).toFixed(2)} MB`);
}
