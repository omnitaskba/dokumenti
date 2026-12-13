'use strict';
// Neutral, made-up demo files (no real people, companies or customers): for the Windows smoke run and the Microsoft
// Store screenshots. Deterministic.
//   makeCatalog({ products })   a product catalogue with attributes (sku, currency, unit, status, xmlns:…), CDATA,
//                               entities and non-ASCII text; products: how many (about 25 nodes each)
//   makeOrders({ orders })      a plain orders export without any attribute (two columns in the app)
//   node scripts/make-demo-files.js <dir> [--products n] [--orders n]   writes catalog.xml, orders.xml, catalog-schema.xsd
//   (the schema is test/fixtures/catalog-schema.xsd, copied)
const fs = require('fs');
const path = require('path');

const ADJ = ['Classic', 'Compact', 'Deluxe', 'Everyday', 'Nordic', 'Urban', 'Studio', 'Outdoor', 'Premium', 'Travel'];
const NOUN = ['Desk Lamp', 'Office Chair', 'Water Bottle', 'Notebook', 'Backpack', 'Coffee Mug', 'Headphones', 'Bookshelf', 'Wall Clock', 'Plant Pot'];
const CATS = [['home', 'Home & Living'], ['office', 'Office'], ['outdoor', 'Outdoor'], ['kitchen', 'Kitchen']];
const COLOURS = ['Graphite', 'Sand', 'Ocean Blue', 'Forest Green', 'Snow White', 'Terracotta'];
const CITIES = ['Springfield', 'Riverton', 'Lakeside', 'Hillview', 'Brookfield', 'Maplewood', 'Fairview', 'Oakridge'];
const STREETS = ['Market Street', 'Elm Avenue', 'Harbour Road', 'Station Square', 'Mill Lane', 'Park Row'];
const FIRST = ['Alex', 'Sam', 'Jordan', 'Taylor', 'Robin', 'Casey', 'Morgan', 'Jamie', 'Lena', 'Mia', 'Noah', 'Emir'];
const LAST = ['Example', 'Sample', 'Demo', 'Placeholder', 'Testwood', 'Fictional', 'Imaginary', 'Madeup'];

function rng(seed) {
  return (k) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 8) % k; }; // the high bits: the low ones repeat
}
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function makeCatalog({ products = 40 } = {}) {
  const r = rng(4242);
  const pick = a => a[r(a.length)];
  const out = ['<?xml version="1.0" encoding="UTF-8"?>',
    '<catalog xmlns:cat="urn:example:catalog" cat:version="2.1" generated="2026-12-01T09:00:00Z" currency="EUR">',
    '  <supplier id="SUP-001" country="NL">',
    '    <name>Example Trading Company</name>',
    '    <contact email="sales@example.com" phone="+31 20 555 0100"/>',
    '  </supplier>',
    '  <categories>'];
  for (const [id, label] of CATS) out.push(`    <category id="${id}">${esc(label)}</category>`);
  out.push('  </categories>', '  <products>');
  for (let i = 1; i <= products; i++) {
    const name = `${pick(ADJ)} ${pick(NOUN)}`;
    const price = (5 + r(300) + r(100) / 100).toFixed(2);
    const stock = r(250);
    const status = stock === 0 ? 'out-of-stock' : stock < 20 ? 'low' : 'available';
    out.push(`    <product sku="P-${String(1000 + i)}" category="${CATS[i % CATS.length][0]}" status="${status}">`);
    out.push(`      <name>${esc(name)}</name>`);
    out.push(`      <price currency="EUR" vat="21">${price}</price>`);
    out.push(`      <stock unit="pcs" warehouse="WH-${1 + r(3)}">${stock}</stock>`);
    out.push(`      <colour>${pick(COLOURS)}</colour>`);
    out.push(`      <dimensions unit="cm" width="${10 + r(60)}" height="${5 + r(80)}" depth="${5 + r(40)}"/>`);
    out.push(`      <weight unit="kg">${(0.2 + r(150) / 10).toFixed(1)}</weight>`);
    if (i % 3 === 0) out.push(`      <description><![CDATA[${name}: durable, easy to clean.\nShips in recycled packaging & plastic-free.]]></description>`);
    else out.push(`      <description>${esc(name)} for home &amp; office use.</description>`);
    out.push('      <tags>');
    out.push(`        <tag>${CATS[i % CATS.length][0]}</tag>`);
    if (i % 2) out.push('        <tag>bestseller</tag>');
    if (i % 5 === 0) out.push('        <tag>new</tag>');
    out.push('      </tags>');
    out.push(`      <rating votes="${r(900)}">${(3 + r(20) / 10).toFixed(1)}</rating>`);
    out.push('    </product>');
  }
  out.push('  </products>', '</catalog>');
  return out.join('\n') + '\n';
}

function makeOrders({ orders = 30 } = {}) {
  const r = rng(777);
  const pick = a => a[r(a.length)];
  const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<orders>', '  <exported>2026-12-01T10:30:00Z</exported>', '  <shop>Example Online Store</shop>'];
  for (let i = 1; i <= orders; i++) {
    out.push('  <order>');
    out.push(`    <number>SO-${20260000 + i}</number>`);
    out.push(`    <date>2026-11-${String(1 + r(28)).padStart(2, '0')}</date>`);
    out.push('    <customer>');
    out.push(`      <name>${pick(FIRST)} ${pick(LAST)}</name>`);
    out.push(`      <email>customer${i}@example.com</email>`);
    out.push('      <address>');
    out.push(`        <street>${1 + r(200)} ${pick(STREETS)}</street>`);
    out.push(`        <city>${pick(CITIES)}</city>`);
    out.push(`        <postcode>${10000 + r(89999)}</postcode>`);
    out.push('      </address>');
    out.push('    </customer>');
    out.push('    <lines>');
    for (let k = 1 + r(3); k > 0; k--) {
      out.push('      <line>');
      out.push(`        <sku>P-${1001 + r(40)}</sku>`);
      out.push(`        <quantity>${1 + r(4)}</quantity>`);
      out.push(`        <price>${(5 + r(300)).toFixed(2)}</price>`);
      out.push('      </line>');
    }
    out.push('    </lines>');
    out.push(`    <status>${pick(['paid', 'shipped', 'delivered', 'returned'])}</status>`);
    out.push('  </order>');
  }
  out.push('</orders>');
  return out.join('\n') + '\n';
}

module.exports = { makeCatalog, makeOrders };

if (require.main === module) {
  const args = process.argv.slice(2);
  const num = (flag, d) => { const i = args.indexOf(flag); return i >= 0 ? Number(args.splice(i, 2)[1]) : d; };
  const products = num('--products', 40);
  const orders = num('--orders', 30);
  const dir = path.resolve(args[0] || '.');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'catalog.xml'), makeCatalog({ products }));
  fs.writeFileSync(path.join(dir, 'orders.xml'), makeOrders({ orders }));
  fs.copyFileSync(path.join(__dirname, '..', 'test', 'fixtures', 'catalog-schema.xsd'), path.join(dir, 'catalog-schema.xsd'));
  console.log(`wrote catalog.xml (${products} products), orders.xml (${orders} orders), catalog-schema.xsd in ${dir}`);
}
