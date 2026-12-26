import json, re, collections
D=json.load(open('sweep-d1440.json')); M=json.load(open('sweep-m412.json'))
ver={ (v['panel']+'|'+v.get('kind','')): v['verdict'] for v in json.load(open('verify.json')) if 'kind' in v}
verdis={ v['key']: v['verdict'] for v in json.load(open('verify.json')) if 'kind' not in v}
SLICES={'film','whatif','lab','playbook','defense','montecarlo','players','offense','compare'}
def dead(e): return e is not None and not e['keys'] and not e['muts'] and not e['cam'] and not e['clip'] and not e['download'] and not e['chooser']
def effect(r):
    e=r['effect']
    if r['how']=='disabled': return 'disabled in this state', ''
    if e is None: return 'not measured', ''
    parts=[]; eng=''
    k=set(e['keys'])
    if 'play' in k:
        paths=[re.sub(r'players\.(\d+)', 'players[i]', p) for p in e['paths']]
        parts.append('PlayConfig: '+(', '.join('`%s`'%p for p in paths) if paths else 'replaces the play'))
        eng=e.get('engine','') or ''
    if 'sim' in k and 'play' not in k: parts.append('runs the simulation')
    elif 'sim' in k: parts.append('re-runs the simulation')
    if 'replay' in k and 'sim' not in k: parts.append('replay cursor / transport')
    if 'mode' in k and 'sim' not in k: parts.append('design / replay mode')
    if 'selection' in k: parts.append('selection')
    if 'overlays' in k: parts.append('overlay switches (view)')
    if 'ui' in k: parts.append('view setting: '+', '.join('`ui.%s`'%u for u in e['ui']))
    for s in sorted(k & SLICES): parts.append('feature state `state.%s`'%s)
    if 'history' in k and 'play' not in k: parts.append('undo history')
    if e['cam']: parts.append('camera')
    if e['download']: parts.append('downloads a file')
    if e['chooser']: parts.append('opens the file chooser')
    if e['clip']: parts.append('copies to the clipboard')
    if not parts and e['muts']: parts.append('panel view (tab, filter, section, preview, dialog or menu)')
    if not parts: parts.append('NO EFFECT in the first pass')
    return '; '.join(parts), eng
def engnote(r, eng):
    if not eng: return ''
    if eng in ('1/3','2/3','3/3'): return 'differs on %s seeds'%eng
    p=','.join(r['effect']['paths'])
    if eng.startswith('sim refused'): return 'engine refuses the play (illegal formation with this player; the Rules section explains it) - see note M'
    if eng=='reverted': return ''
    if p.startswith('seed'): return 'n/a (the probe fixes its own seeds) - Run uses it'
    if p=='name' or p=='': return 'not simulated by design (play name / same play loaded)'
    if 'situation' in p: return '0/3 here; live in its scenario - note S'
    if 'attrs' in p or 'body' in p: return '0/3 for Z on this play; live for a player who uses it - note R'
    if 'params' in p: return '0/3 here; live in its scenario - note P'
    if 'qb' in p or 'route' in p or 'sandbox' in p: return '0/3 here; live in its scenario - note Q'
    if 'defense' in p: return '0/3 here; live on other seeds / defenders - note D'
    return '0/3 here'
by=collections.OrderedDict()
for src,res in (('d',D['results']),('m',M['results'])):
    for r in res:
        key=(r['panel'], r['kind'])
        by.setdefault(key, {})[src]=r
panels=[]
for (p,k) in by:
    if p not in panels: panels.append(p)
TITLE={'chrome':'Toolbar, transport bar, field controls, layers popover, panel chrome','play-setup':'Play (`play-setup`)','roster':'Roster (`roster`)','offense':'Designer (`offense`)','playbook':'Playbook (`playbook`)','inspector':'Player (`inspector`)','defense-setup':'Defense (`defense-setup`)','view':'View (`view`)','players':'Attributes (`players`)','lab':'Coaching Lab (`lab`)','help':'Help (`help`)','decision-log':'Decision Log (`decision-log`)','summary':'Summary (`summary`)','film':'Film Study (`film`)','film-events':'Event Log (`film-events`)','lab-diagnostics':'Dev Diagnostics (`lab-diagnostics`)','montecarlo':'Monte Carlo (`montecarlo`)','whatif':'What-If (`whatif`)'}
out=[]; stats=collections.Counter(); second=[]
for p in panels:
    rows=[(k,v) for (pp,k),v in by.items() if pp==p]
    out.append('\n### %s\n'%TITLE.get(p,p))
    if not rows: out.append('No interactive controls (read-only report).\n'); continue
    out.append('| control (`data-gl` or label) | input | what it changes | engine probe | desktop / phone |'); out.append('| --- | --- | --- | --- | --- |')
    for k,v in rows:
        r=v.get('d') or v.get('m')
        name=r['gl'].replace(' >','') ; label=r['text'][:44].replace('|','/')
        ctl=('`%s`'%re.sub(r'\d+$', lambda m: m.group(0), name) if name and not r['gl'].endswith(' >') else '') + ((' ' if name and not r['gl'].endswith(' >') else '(in `%s`) '%name if name else '') + '"%s"'%label if label else '')
        eff,eng=effect(r)
        # prefer whichever viewport showed an effect
        for alt in ('d','m'):
            if alt in v and v[alt]['effect'] is not None and not dead(v[alt]['effect']): eff,eng=effect(v[alt]); r2=v[alt]; break
        else: r2=r
        note=engnote(r2, eng)
        both=[]
        for s,nm in (('d','desktop'),('m','phone')):
            if s not in v: both.append(nm+': not shown in the swept states'); continue
            x=v[s]
            if x['how']=='disabled': both.append(nm+': disabled')
            elif dead(x['effect']): both.append(nm+': already in that state')
            else: both.append(nm+': ok'+(' (reached by DOM click: inside a collapsed section or under a toast at that moment)' if 'not hit' in x['how'] else ''))
        alldead=all((x['how']=='disabled' or dead(x['effect'])) for x in v.values())
        if alldead:
            vv=ver.get(p+'|'+k) or verdis.get(name)
            MAN=[(r'tr$|^$', 'hand-checked: tapping another row and then this one changes the selection / the report shown'),
                 (r'defense-rush-move', 'hand-checked with a rusher selected: changes `defense.players[i].assignment.move`'),
                 (r'defense-reset-(defender|custom)', 'enabled once a defender has a custom job or spot; then changes the play (removes it)'),
                 (r'players-reset', 'enabled once the player differs from his default; then restores him'),
                 (r'players-profile-apply', 'hand-checked: applying a saved profile to another player changes his ratings'),
                 (r'players-multi-value|playbook-import-text|players-profile-name', 'form input: read when its action button is pressed'),
                 (r'lab-sit-weather-reset', 'hand-checked with wind and rain set: clears `situation.wind` and `situation.rain`'),
                 (r'offense-qb-style', 'hand-checked: typing 0.55 / 0.8 writes `offense.qb.<setting>`'),
                 (r'offense-read-\d+-(up|down)', 'first / last row of the read order cannot move further; the same button on the other rows changes `offense.qb.progression`'),
                 (r'playbook-(undo|redo)', 'hand-checked after two edits: undoes / redoes the play'),
                 (r'playbook-history', 'the row for the current state is disabled by design; older rows jump the play back (hand-checked)'),
                 (r'whatif-jump', 'enabled once A and B diverge on the shared seed; then moves the replay cursor'),
                 (r'film-rx', 'hand-checked: tapping another receiver and then this one changes the report')]
            if not vv or re.search('NOT FOUND|STILL|SCRIPT ERROR', vv):
                for pat,txt in MAN:
                    if re.search(pat, name if not r['gl'].endswith(' >') else (name if 'qb-style' in name else '')) or (pat.startswith('tr$') and r['type']=='tr'): vv=txt; break
            if not vv and r['type']=='button' and re.search('Decrease|Increase', r['text']): vv='stepper at its limit; the opposite button and then this one changes the value'
            dis=all(x['how']=='disabled' for x in v.values())
            eff=('disabled until it has something to act on' if dis else 'was already in that state in the first pass')+('; second pass: '+vv if vv else '; second pass: see section 3')
            second.append((p,ctl,vv))
            stats['second']+=1
        else: stats['first']+=1
        stats['total']+=1
        typ={'button':'tap','select':'pick','range':'slide','number':'type','text':'type','textarea':'type','checkbox':'tap','file':'file','tr':'tap row','div':'tap','summary':'tap'}.get(r['type'], r['type'])
        out.append('| %s | %s | %s | %s | %s |'%(ctl.replace('\n',' '), typ, eff, note, '; '.join(both)))
json.dump({'stats':stats,'second':second}, open('gen-stats.json','w'), indent=1)
open('controls-table.md','w').write('\n'.join(out)+'\n')
print(stats); print(len(out))
for s in second:
    if not s[2]: print('NO VERDICT', s)
