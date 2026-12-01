#!/usr/bin/env python3
"""Regenerate tokens.css from tokens.json. Run: python3 build-tokens.py"""
import json, re, os
U = os.path.dirname(os.path.abspath(__file__)); t = json.load(open(U + '/tokens.json'))
def val(v, th):
    if isinstance(v, str): v = {'light': v}
    x = v.get(th, v.get('light')); m = re.fullmatch(r'\{(.+)\}', x)
    return 'var(--%s)' % m.group(1) if m else x
out = ['/* Dokumenti tokens - generated from tokens.json by build-tokens.py. Do not edit by hand. */']
for th, sel in (('light', ':root, [data-theme="light"]'), ('dark', '[data-theme="dark"]')):
    rows = ['  --%s: %s;' % (c['name'], val(c['value'], th)) for c in t['color']['tokens']]
    if th == 'light': rows += ['  --%s: %s;' % (c['name'], c['value']) for c in t['shadow']['tokens']]
    out.append(sel + ' {\n' + '\n'.join(rows) + '\n}')
rows = []
for fam in ('spacing', 'radius', 'size'): rows += ['  --%s: %s;' % (c['name'], c['value']) for c in t[fam]['tokens']]
rows += ['  --font-%s: %s;' % (k, v) for k, v in t['type']['families'].items()]
out.append(':root {\n' + '\n'.join(rows) + '\n}')
open(U + '/tokens.css', 'w').write('\n\n'.join(out) + '\n')
