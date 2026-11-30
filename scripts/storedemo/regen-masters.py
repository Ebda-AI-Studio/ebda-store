# Ruling DEMO-REGEN-1: re-render the demo stores' photos at full quality with Cloudflare Workers AI FLUX.2 [dev], the
# model hero-hires/hires.py already uses. Each committed asset is the REFERENCE (input_image_0), so product, angle,
# composition and palette stay; the store's own prompt (prompts.py) restates the subject. Output: <OUT>/<store>/<stem>.jpg
# at 2048 px long edge for the *-2k heroes and 1200 px for everything else (the encode.sh cap), aspect kept.
#
# Runs in CI (.github/workflows/cf-demo-masters-generate.yml, workflow_dispatch) with CLOUDFLARE_API_TOKEN +
# CLOUDFLARE_ACCOUNT_ID from the production environment, never from a laptop shell. Stdlib only, serial, a fixed
# sleep after every success (no retry on 429: a 429 stops the run, rerun resumes because finished files are skipped).
# Touches no production data; the token is never printed. An empty or non-image reply is a failure.
#   python3 scripts/storedemo/regen-masters.py --out demo-masters [--stores qamar,souq] [--only name,name] [--sleep 3]
import argparse, base64, importlib.util, json, os, re, subprocess, sys, time, urllib.error, urllib.request, uuid

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODEL = '@cf/black-forest-labs/flux-2-dev'
STORES = ['qamar', 'souq', 'jasmine', 'lamma', 'dahab']
STYLE = ('The same photograph at high resolution. Keep the composition, subjects, colours and lighting of the reference exactly; '
         'sharp realistic photograph, fine natural detail, no text, no logos, no watermark, no orange. ')


def dims(w, h, long_edge):
    s = long_edge / max(w, h)
    return max(16, round(w * s / 16) * 16), max(16, round(h * s / 16) * 16)


def webp_size(path):
    out = subprocess.run(['sips', '-g', 'pixelWidth', '-g', 'pixelHeight', path], capture_output=True, text=True, check=True).stdout
    return int(re.search(r'pixelWidth: (\d+)', out).group(1)), int(re.search(r'pixelHeight: (\d+)', out).group(1))


def multipart(fields, file_field, file_bytes):
    b = uuid.uuid4().hex
    parts = []
    for k, v in fields.items():
        parts.append(f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    parts.append(f'--{b}\r\nContent-Disposition: form-data; name="{file_field}"; filename="ref.jpg"\r\nContent-Type: image/jpeg\r\n\r\n'.encode() + file_bytes + b'\r\n')
    parts.append(f'--{b}--\r\n'.encode())
    return b''.join(parts), f'multipart/form-data; boundary={b}'


def render(url, token, prompt, w, h, ref_jpg):
    body, ctype = multipart({'prompt': prompt, 'width': w, 'height': h, 'steps': 28}, 'input_image_0', ref_jpg)
    req = urllib.request.Request(url, body, {'Authorization': 'Bearer ' + token, 'Content-Type': ctype})
    j = json.load(urllib.request.urlopen(req, timeout=240))
    if not j.get('success'): raise RuntimeError('api: ' + json.dumps(j.get('errors'))[:300])
    raw = base64.b64decode(j['result']['image'])
    if len(raw) < 20000: raise RuntimeError(f'empty/tiny output ({len(raw)} bytes)')
    return raw


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', required=True); ap.add_argument('--stores', default=','.join(STORES))
    ap.add_argument('--only', default=''); ap.add_argument('--sleep', type=float, default=3.0)
    a = ap.parse_args()
    token, acct = os.environ.get('CLOUDFLARE_API_TOKEN', ''), os.environ.get('CLOUDFLARE_ACCOUNT_ID', '')
    if not token or not acct: sys.exit('CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required')
    url = f'https://api.cloudflare.com/client/v4/accounts/{acct}/ai/run/{MODEL}'
    only = {x for x in a.only.split(',') if x}
    done = failed = calls = 0
    for store in [s for s in a.stores.split(',') if s in STORES]:
        d = os.path.join(ROOT, f'{store}-demo')
        spec = importlib.util.spec_from_file_location(f'prompts_{store}', os.path.join(d, 'prompts.py'))
        m = importlib.util.module_from_spec(spec); sys.path.insert(0, d); spec.loader.exec_module(m)
        out_dir = os.path.join(a.out, store); os.makedirs(out_dir, exist_ok=True)
        log = open(os.path.join(a.out, 'regen-log.jsonl'), 'a')
        for f in sorted(os.listdir(os.path.join(d, 'assets'))):
            if not f.endswith('.webp'): continue   # the two qamar mp4 heroes are out of scope
            stem = f[:-5]
            if only and stem not in only: continue
            dest = os.path.join(out_dir, stem + '.jpg')
            if os.path.exists(dest) and os.path.getsize(dest) > 20000: continue
            ref = os.path.join(d, 'assets', f)
            rw, rh = webp_size(ref)
            w, h = dims(rw, rh, 2048 if stem.endswith('-2k') else 1200)
            tmp = dest + '.ref.jpg'
            subprocess.run(['sips', '-s', 'format', 'jpeg', '-s', 'formatOptions', '95', ref, '--out', tmp], capture_output=True, check=True)
            prompt = STYLE + re.sub(r'\s+', ' ', m.P.get(re.sub(r'-2k$', '', stem), ''))[:600]
            try:
                calls += 1
                raw = render(url, token, prompt, w, h, open(tmp, 'rb').read())
                open(dest, 'wb').write(raw); done += 1
                log.write(json.dumps({'store': store, 'asset': stem, 'model': MODEL, 'size': [w, h], 'ref': [rw, rh], 'bytes': len(raw), 'prompt': prompt}) + '\n'); log.flush()
                print('ok', store, stem, f'{w}x{h}', len(raw), flush=True)
                time.sleep(a.sleep)
            except urllib.error.HTTPError as e:
                print('http', e.code, store, stem, flush=True)
                if e.code in (401, 403, 429): sys.exit(f'stopping on HTTP {e.code}; rerun resumes (finished files are skipped)')
                failed += 1
            except Exception as e:
                print('err', type(e).__name__, store, stem, str(e)[:200], flush=True); failed += 1
            finally:
                if os.path.exists(tmp): os.remove(tmp)
    print(f'done ok={done} failed={failed} calls={calls}')
    sys.exit(1 if failed else 0)


main()
