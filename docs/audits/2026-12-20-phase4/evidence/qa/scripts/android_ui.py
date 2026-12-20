#!/usr/bin/env python3
"""Small adb/uiautomator helper for the Notelikeus Android runtime checklist.

  android_ui.py dump [--all]             print visible nodes (text / content-desc / bounds / checked)
  android_ui.py find <text> [--nth N]    print matching nodes
  android_ui.py tap <text> [--nth N]     tap the centre of the first/nth node matching text or desc
  android_ui.py tapxy <x> <y>            tap absolute coordinates
  android_ui.py shot <name>              save screenshot to evidence/android/<name>.png
  android_ui.py text <string>            type text (spaces become %s)
  android_ui.py key <keycode>            e.g. KEYCODE_BACK, KEYCODE_HOME, KEYCODE_ENTER
  android_ui.py wait <text> [secs]       wait until a node matching text appears (default 20s)
  android_ui.py count <text>             count nodes matching text
"""
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

ADB = os.environ.get('ADB', 'adb')
SERIAL = os.environ.get('ANDROID_SERIAL', 'emulator-5554')
EVIDENCE = '/tmp/notelikeus-phase4-qa/evidence/android'
os.makedirs(EVIDENCE, exist_ok=True)


def adb(*args, binary=False, timeout=60):
    cmd = [ADB, '-s', SERIAL, *args]
    if binary:
        return subprocess.run(cmd, capture_output=True, timeout=timeout).stdout
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)


def dump_xml():
    for attempt in range(5):
        r = adb('shell', 'uiautomator', 'dump', '/sdcard/qa2_ui.xml')
        if 'dumped' in (r.stdout + r.stderr).lower() or r.returncode == 0:
            xml = adb('exec-out', 'cat', '/sdcard/qa2_ui.xml').stdout
            if xml.strip().startswith('<?xml'):
                try:
                    return ET.fromstring(xml)
                except ET.ParseError:
                    pass
        time.sleep(0.6)
    raise SystemExit('uiautomator dump failed')


def nodes(root):
    out = []
    for n in root.iter('node'):
        b = n.attrib.get('bounds', '')
        m = re.match(r'\[(\d+),(\d+)\]\[(\d+),(\d+)\]', b)
        if not m:
            continue
        x1, y1, x2, y2 = map(int, m.groups())
        if x2 <= x1 or y2 <= y1:
            continue
        out.append({
            'text': n.attrib.get('text', ''),
            'desc': n.attrib.get('content-desc', ''),
            'cls': n.attrib.get('class', '').split('.')[-1],
            'bounds': (x1, y1, x2, y2),
            'clickable': n.attrib.get('clickable') == 'true',
            'checked': n.attrib.get('checked') == 'true',
            'focused': n.attrib.get('focused') == 'true',
            'enabled': n.attrib.get('enabled') != 'false',
            'resource': n.attrib.get('resource-id', ''),
            'hint': n.attrib.get('hint', ''),
        })
    return out


def matches(n, needle):
    needle = needle.lower()
    # Exact match on the visible label first; otherwise substring.
    if n['text'].lower() == needle or n['desc'].lower() == needle:
        return True
    hay = ' '.join([n['text'], n['desc'], n['resource'], n['hint']]).lower()
    return needle in hay


def do_dump(all_nodes=False):
    root = dump_xml()
    ns = nodes(root)
    for n in ns:
        if not all_nodes and not (n['text'] or n['desc'] or n['clickable'] or n['hint'] or n['cls'] in ('EditText',)):
            continue
        x1, y1, x2, y2 = n['bounds']
        flags = ''.join(['C' if n['clickable'] else '-', 'K' if n['checked'] else '-', 'F' if n['focused'] else '-'])
        label = n['text'] or n['desc'] or n['hint'] or ''
        print(f"{flags} {n['cls']:14} [{x1},{y1}][{x2},{y2}] {label!r}" + (f" desc={n['desc']!r}" if n['desc'] and n['text'] else ''))


def find_nodes(needle):
    ns = [n for n in nodes(dump_xml()) if matches(n, needle)]
    exact = [n for n in ns if n['text'].lower() == needle.lower() or n['desc'].lower() == needle.lower()]
    return exact or ns


def do_tap_edit(index):
    edits = [n for n in nodes(dump_xml()) if n['cls'] == 'EditText']
    if len(edits) <= index:
        raise SystemExit(f'only {len(edits)} EditText nodes')
    x1, y1, x2, y2 = edits[index]['bounds']
    adb('shell', 'input', 'tap', str((x1 + x2) // 2), str((y1 + y2) // 2))
    print(f'tapped EditText[{index}] at ({(x1 + x2) // 2},{(y1 + y2) // 2})')


def do_tap(needle, nth=0):
    ns = find_nodes(needle)
    if not ns:
        # Try again after a short wait (animations, dialogs).
        time.sleep(1.0)
        ns = find_nodes(needle)
    if not ns:
        raise SystemExit(f'no node matching {needle!r}')
    # Prefer clickable nodes; otherwise tap the first match.
    clickable = [n for n in ns if n['clickable']]
    pick = (clickable or ns)[nth] if len(clickable or ns) > nth else (clickable or ns)[0]
    x1, y1, x2, y2 = pick['bounds']
    x, y = (x1 + x2) // 2, (y1 + y2) // 2
    adb('shell', 'input', 'tap', str(x), str(y))
    print(f'tapped {needle!r} at ({x},{y}) [{pick["text"] or pick["desc"]}]')


def do_shot(name):
    data = adb('exec-out', 'screencap', '-p', binary=True)
    path = os.path.join(EVIDENCE, name if name.endswith('.png') else name + '.png')
    with open(path, 'wb') as f:
        f.write(data)
    print(path)


def do_text(value):
    adb('shell', 'input', 'text', value.replace(' ', '%s').replace("'", "\\'"))


def do_wait(needle, secs=20):
    deadline = time.time() + secs
    while time.time() < deadline:
        ns = find_nodes(needle)
        if ns:
            print(f'found {needle!r}: {ns[0]["text"] or ns[0]["desc"]!r} at {ns[0]["bounds"]}')
            return
        time.sleep(0.7)
    raise SystemExit(f'timeout waiting for {needle!r}')


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    cmd = sys.argv[1]
    args = sys.argv[2:]
    if cmd == 'dump':
        do_dump('--all' in args)
    elif cmd == 'find':
        for n in find_nodes(args[0]):
            print(n)
    elif cmd == 'tap':
        nth = int(args[args.index('--nth') + 1]) if '--nth' in args else 0
        do_tap(args[0], nth)
    elif cmd == 'tapxy':
        adb('shell', 'input', 'tap', args[0], args[1])
        print(f'tapped ({args[0]},{args[1]})')
    elif cmd == 'tapedit':
        do_tap_edit(int(args[0]))
    elif cmd == 'edits':
        for i, n in enumerate([x for x in nodes(dump_xml()) if x['cls'] == 'EditText']):
            print(i, n['bounds'], repr(n['text']), repr(n['hint']))
    elif cmd == 'shot':
        do_shot(args[0])
    elif cmd == 'text':
        do_text(args[0])
    elif cmd == 'key':
        adb('shell', 'input', 'keyevent', args[0])
        print(f'key {args[0]}')
    elif cmd == 'wait':
        do_wait(args[0], float(args[1]) if len(args) > 1 else 20)
    elif cmd == 'count':
        print(len(find_nodes(args[0])))
    else:
        raise SystemExit(__doc__)


if __name__ == '__main__':
    main()
