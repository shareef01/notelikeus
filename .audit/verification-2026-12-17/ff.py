import json, subprocess, time, urllib.request, os, shutil, sys
PROFILE = os.path.expanduser('~/snap/firefox/common/nlk-smoke-profile')
shutil.rmtree(PROFILE, ignore_errors=True); os.makedirs(PROFILE)
PORT = 4577
gd = subprocess.Popen(['/snap/bin/geckodriver', '--port', str(PORT)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(2)
def call(method, path, body=None):
    req = urllib.request.Request(f'http://127.0.0.1:{PORT}{path}', method=method, data=json.dumps(body).encode() if body is not None else None, headers={'Content-Type': 'application/json'})
    try:
        return json.load(urllib.request.urlopen(req, timeout=60))['value']
    except urllib.error.HTTPError as e:
        raise RuntimeError(e.read().decode()[:300])
def start(offline=False):
    open(os.path.join(PROFILE, 'user.js'), 'w').write('user_pref("browser.offline", %s);\nuser_pref("browser.shell.checkDefaultBrowser", false);\n' % ('true' if offline else 'false'))
    v = call('POST', '/session', {'capabilities': {'alwaysMatch': {'browserName': 'firefox', 'moz:firefoxOptions': {'args': ['-headless', '-profile', PROFILE]}}}})
    return v['sessionId']
S = None
def js(script, *args): return call('POST', f'/session/{S}/execute/sync', {'script': script, 'args': list(args)})
def find(css): return call('POST', f'/session/{S}/element', {'using': 'css selector', 'value': css})['element-6066-11e4-a52e-4f735466cecf']
def keys(el, text): call('POST', f'/session/{S}/element/{el}/value', {'text': text})
def click(el): call('POST', f'/session/{S}/element/{el}/click', {})
def waitjs(script, t=20):
    end = time.time() + t
    while time.time() < end:
        r = js(script)
        if r: return r
        time.sleep(0.3)
    raise RuntimeError('timeout: ' + script[:80])
BTN = "const f=(re)=>[...document.querySelectorAll('button,[role=menuitemradio],[role=menuitem]')].find(e=>re.test((e.getAttribute('aria-label')||e.textContent||'').trim()));"
def press(re): return js(BTN + f"const b=f(/{re}/i); if(!b) return false; b.click(); return true;")
out = {}
def log(k, v): out[k] = v; print(k, json.dumps(v, ensure_ascii=False)[:400], flush=True)
try:
    S = start()
    call('POST', f'/session/{S}/window/rect', {'width': 1366, 'height': 900})
    call('POST', f'/session/{S}/url', {'url': 'https://notelikeus.pages.dev/'})
    waitjs("return !document.getElementById('boot-splash')")
    waitjs(BTN + "const b=f(/^Continue without an account$/); if(b){b.click();} return !!document.querySelector('[aria-label=\"Account and settings\"]')||!!f(/new note|add note/i)")
    log('sw', waitjs("return navigator.serviceWorker.ready.then(r=>r.active&&r.active.state)||false") if False else js("return !!navigator.serviceWorker.controller||'no controller yet'"))
    time.sleep(1.5)
    press('^(new note|add note)$')
    waitjs("return !!document.querySelector('[aria-label=\"Note body\"]')"); time.sleep(0.8)
    keys(find('textarea[placeholder=Title]'), 'ملاحظة تجريبية')
    body = find('[aria-label="Note body"]'); click(body)
    keys(body, 'هذه ملاحظة قصيرة'); keys(body, '\ue007'); keys(body, 'English line'); time.sleep(0.6)
    log('arabicEnglish', js("""const p=[...document.querySelectorAll('.rich-note-body p')];
      const gap=(el,s)=>{const r=document.createRange();r.selectNodeContents(el);const t=r.getBoundingClientRect(),b=el.getBoundingClientRect();return Math.round(s==='right'?b.right-t.right:t.left-b.left)};
      return {paragraphs:p.map(x=>x.textContent),arabicRightGap:gap(p[0],'right'),englishLeftGap:gap(p[1],'left')}"""))
    press('^Editor layout:'); time.sleep(0.4)
    log('layoutMenu', js("return [...document.querySelectorAll('[role=menuitemradio]')].map(e=>e.textContent.trim())"))
    call('POST', f'/session/{S}/actions', {'actions': [{'type': 'key', 'id': 'k', 'actions': [{'type': 'keyDown', 'value': '\ue00c'}, {'type': 'keyUp', 'value': '\ue00c'}]}]}); time.sleep(0.3)
    press('^Set reminder$'); time.sleep(0.6)
    log('reminderDialog', js("return document.body.innerText.split('\\n').filter(l=>/notif|remind|permission|blocked/i.test(l)).slice(0,8)"))
    call('POST', f'/session/{S}/actions', {'actions': [{'type': 'key', 'id': 'k', 'actions': [{'type': 'keyDown', 'value': '\ue00c'}, {'type': 'keyUp', 'value': '\ue00c'}]}]}); time.sleep(0.3)
    press('^More options$'); time.sleep(0.4); log('blue', press('^Blue$')); press('^Done$'); time.sleep(0.3)
    press('^Back$'); time.sleep(0.8)
    press('^(new note|add note)$'); waitjs("return !!document.querySelector('[aria-label=\"Note body\"]')"); time.sleep(0.8)
    keys(find('textarea[placeholder=Title]'), 'Checklist order')
    press('^\\+ Add checklist$'); time.sleep(0.5)
    items = lambda: call('POST', f'/session/{S}/elements', {'using': 'css selector', 'value': 'input[placeholder="List item"],textarea[placeholder="List item"]'})
    k = 'element-6066-11e4-a52e-4f735466cecf'
    e = items()[0][k]; keys(e, 'first (done)'); keys(e, '\ue007'); time.sleep(0.4)
    e = items()[1][k]; keys(e, 'second open'); keys(e, '\ue007'); time.sleep(0.4)
    e = items()[2][k]; keys(e, 'third open'); time.sleep(0.3)
    log('tick', js("const c=[...document.querySelectorAll('[role=checkbox],input[type=checkbox]')].find(e=>/first \\(done\\)/.test(e.getAttribute('aria-label')||'')); if(!c) return 'none'; c.click(); return 'clicked'")); time.sleep(0.6)
    log('editorOrder', js("return [...document.querySelectorAll('[placeholder=\"List item\"]')].map(e=>e.value)"))
    press('^Back$'); time.sleep(0.8)
    log('cardChecklist', js("const h=[...document.querySelectorAll('h2')].find(h=>h.textContent==='Checklist order'); let n=h; while(n&&!/second open/.test(n.innerText)) n=n.parentElement; return n?n.innerText.split('\\n'):'none'"))
    press('^(new note|add note)$'); waitjs("return !!document.querySelector('[aria-label=\"Note body\"]')"); time.sleep(0.8)
    keys(find('textarea[placeholder=Title]'), 'Plain note'); press('^Back$'); time.sleep(0.8)
    log('cardsBefore', js("return document.querySelectorAll('[data-note-open]').length"))
    log('blueFilter', js("const b=document.querySelector('[role=group][aria-label=\"Color filter\"] button[aria-label=\"Blue\"]'); if(!b) return 'no button'; b.click(); return 'clicked'")); time.sleep(0.6)
    log('cardsBlue', js("return document.querySelectorAll('[data-note-open]').length"))
    press('clear all filters|clear filters'); time.sleep(0.6)
    log('cardsCleared', js("return document.querySelectorAll('[data-note-open]').length"))
    call('POST', f'/session/{S}/refresh', {}); waitjs("return !document.getElementById('boot-splash')"); time.sleep(1.5)
    log('afterReload', js("return [...document.querySelectorAll('h2')].map(h=>h.textContent)"))
    log('swControlled', js("return !!navigator.serviceWorker.controller"))
    call('DELETE', f'/session/{S}')
    S = start(offline=True)
    call('POST', f'/session/{S}/url', {'url': 'https://notelikeus.pages.dev/'})
    waitjs("return !document.getElementById('boot-splash')", 40); time.sleep(2)
    log('offlineRestart', {'online': js("return navigator.onLine"), 'titles': js("return [...document.querySelectorAll('h2')].map(h=>h.textContent)")})
    call('DELETE', f'/session/{S}')
    json.dump(out, open('firefox.json', 'w'), ensure_ascii=False, indent=1)
except Exception as ex:
    print('FAIL', str(ex)[:400]); 
finally:
    try: call('DELETE', f'/session/{S}')
    except Exception: pass
    gd.terminate()
