#!/usr/bin/env python3
"""AKJ kirtan pushed until it clips like a hall's mixer line-in, through the app's input/core.js.

  sim.py fetch  <work>   two AKJ videos and their approved pangti times (segment-reviewer)
  sim.py make   <work>   hot / extreme / quiet line-ins, a modelled laptop microphone, the app's output
  sim.py score  <work> <v6|zip> <part> <parts>   letter error of each on the approved pangtis
  sim.py report <work>
  sim.py sweep  <work> <v6|zip>   letter error of the raw line-in as it is driven harder and harder

Clipping is matched to samples cut off per second (at 16 kHz) in Fremont line-in recordings: 274 (Dec 26
04:05 UTC) and 1313 (Dec 24 04:20). The microphone is a MODEL (0.9 s reverb, noise 15 dB down), not a
recording from a hall: the app's gain from changing source in a real hall is not what this measures.
"""
import glob, io, json, os, re, subprocess, sys, urllib.request
from concurrent.futures import ThreadPoolExecutor
import numpy as np, soundfile as sf

HERE = os.path.dirname(os.path.abspath(__file__))
API = 'https://jssaluja-segment-reviewer.hf.space/api/kirtan/datasets/'
VIDEOS = {'3_fMwvnjY1A': 3200, '1W3Bqbf5_MM': 1270}  # seconds used
CONDS = ['clean', 'mic', 'hot', 'hot.auto', 'extreme', 'extreme.auto', 'quiet', 'quiet.auto']
rd = lambda f: np.fromfile(f, 'f4')


def get(path):
    from huggingface_hub import get_token
    r = urllib.request.Request(API + path, headers={'Authorization': 'Bearer ' + get_token()})
    return urllib.request.urlopen(r, timeout=100).read()


def fetch(w):
    def part(a):
        v, s, e = a
        x = sf.read(io.BytesIO(get(f'{v}/audio/range?start={s}&end={e}')), dtype='float32')[0]
        return x if x.ndim == 1 else x[:, 0]
    jobs = [(v, s, min(s + 640, n)) for v, n in VIDEOS.items() for s in range(0, n, 640)]
    with ThreadPoolExecutor(4) as t:
        parts = list(t.map(part, jobs))
    for v in VIDEOS:
        x = np.concatenate([p for j, p in zip(jobs, parts) if j[0] == v])
        x.astype('f4').tofile(f'{w}/{v}.src.f32')
        open(f'{w}/{v}.json', 'wb').write(get(v + '/segments'))
        print(v, round(len(x) / 960000, 1), 'min')


def loud(x):
    return np.median(np.sqrt((x[:len(x) // 4000 * 4000].reshape(-1, 4000) ** 2).mean(1)))


def make(w):
    from scipy.signal import butter, fftconvolve, sosfilt
    rng = np.random.RandomState(1)
    t = np.arange(int(.9 * 16000)) / 16000
    rir = rng.randn(len(t)) * np.exp(-6.9 * t / .9)
    rir /= np.sqrt((rir ** 2).sum())
    lvl = lambda x, d: x * 10 ** (d / 20) / loud(x)
    for v in VIDEOS:
        c = lvl(rd(f'{w}/{v}.src.f32').astype('f8'), -22)
        room = lvl(c + .8 * fftconvolve(c, rir)[:len(c)], -22)
        n = sosfilt(butter(1, 400, fs=16000, output='sos'), rng.randn(len(c)))
        room += n * loud(room) / np.sqrt((n ** 2).mean()) * 10 ** (-15 / 20)
        save = lambda k, x: np.clip(x, -1, 1).astype('f4').tofile(f'{w}/{v}.{k}.f32')
        save('clean', c), save('mic', room), save('quiet', np.round(lvl(c, -48) * 32768) / 32768)
        for k, per_s in (('hot', 274), ('extreme', 1313)):
            lo, hi = 0, 40
            for _ in range(18):
                g = (lo + hi) / 2
                lo, hi = (g, hi) if (np.abs(c) * 10 ** (g / 20) >= .985).mean() * 16000 < per_s else (lo, g)
            save(k, c * 10 ** (g / 20))
            print(v, k, f'gain {g:+.1f} dB')
        for k in ('hot', 'extreme', 'quiet'):
            r = subprocess.run(['node', HERE + '/replay.js', f'{w}/{v}.{k}.f32', f'{w}/{v}.mic.f32', f'{w}/{v}.{k}.auto.f32'],
                               capture_output=True, text=True, check=True)
            r = json.loads(r.stdout)
            print(v, k, 'on mic', r['onMicPct'], '%', r['switches'][:6], 'peak', round(r['peak'], 3), 'gain', r['gain'][:4], '..', r['gain'][-3:])


def model(mdl):
    import onnxruntime as ort, sentencepiece as spm
    if mdl == 'v6':
        d = glob.glob(os.path.expanduser('~/.cache/huggingface/hub/models--jssaluja--sggs-asr-sravaani-v6-onnx/snapshots/*/'))[0]
        onnx, tok, blank = d + 'sggs-asr-sravaani-v6.int8.onnx', d + 'bpe.model', 512
    else:
        d = HERE + '/../../build-resources/voice-follow/speech-pack/'
        onnx, tok, blank = d + 'zipformer-v1-ctc.fp32.onnx', d + 'chars.model', 0
    o = ort.SessionOptions()
    o.intra_op_num_threads = 2
    s = ort.InferenceSession(onnx, o, providers=['CPUExecutionProvider'])
    sp = spm.SentencePieceProcessor(model_file=tok)
    letters = lambda t: re.sub(r'[^\u0a01-\u0a5e\u0a70-\u0a75]', '', t)

    def hear(x):
        lp, n = s.run(['log_probs', 'out_len'], {'audio': x[None], 'audio_len': np.array([len(x)], np.int64)})
        t = lp[0, :int(n[0])].argmax(1)
        return letters(sp.decode([int(c) for j, c in enumerate(t) if c != blank and (j == 0 or t[j - 1] != c)]))

    def edits(a, b):
        p = list(range(len(b) + 1))
        for i, ch in enumerate(a, 1):
            q = [i]
            for j, c in enumerate(b, 1):
                q.append(min(p[j] + 1, q[-1] + 1, p[j - 1] + (ch != c)))
            p = q
        return p[-1]
    return hear, letters, edits


def approved(w, v, letters, total):
    for x in json.load(open(f'{w}/{v}.json'))['segments']:
        i, j = (int((float(x[k]) + d) * 16000) for k, d in (('start_sec', -.2), ('end_sec', .2)))
        ref = letters(x['asr_text'])
        # The first minute is before the first change of source.
        if x['status'] == 'approved' and i >= 960000 and j <= total and len(ref) >= 6 and j - i <= 400000:
            yield i, j, ref


def score(w, mdl, part, parts):
    hear, letters, edits = model(mdl)
    out = []
    for v in VIDEOS:
        a = {c: rd(f'{w}/{v}.{c}.f32') for c in CONDS}
        for i, j, ref in list(approved(w, v, letters, len(a['clean'])))[part::parts]:
            out.append(dict(v=v, len=len(ref), **{c: edits(hear(a[c][i:j]), ref) for c in CONDS}))
    json.dump(out, open(f'{w}/cer.{mdl}.{part}.json', 'w'))


def sweep(w, mdl):
    hear, letters, edits = model(mdl)
    rows, n, cut = {}, 0, {}
    for v in VIDEOS:
        c, m = rd(f'{w}/{v}.clean.f32'), rd(f'{w}/{v}.mic.f32')
        for i, j, ref in list(approved(w, v, letters, len(c)))[::2]:
            n += len(ref)
            rows['mic'] = rows.get('mic', 0) + edits(hear(m[i:j]), ref)
            for g in (0, 10, 15, 20, 25, 30, 35):
                y = np.clip(c[i:j] * 10 ** (g / 20), -1, 1)
                rows[g] = rows.get(g, 0) + edits(hear(y), ref)
                cut.setdefault(g, []).append((np.abs(y) >= .985).mean() * 16000)
    print(mdl, {k: f'{100 * e / n:.1f}% ({np.mean(cut[k]):.0f} cut/s)' if k in cut else f'{100 * e / n:.1f}%' for k, e in rows.items()})


def report(w):
    rng = np.random.RandomState(0)
    for m in ('v6', 'zip'):
        rows = [x for f in glob.glob(f'{w}/cer.{m}.*.json') for x in json.load(open(f))]
        n = np.array([x['len'] for x in rows])
        col = lambda c: np.array([x[c] for x in rows])
        print(m, len(rows), 'pangtis')
        for c in CONDS:
            s = ''
            if c.endswith('.auto'):
                d = col(c) - col(c[:-5])
                b = [100 * d[i].sum() / n[i].sum() for i in rng.randint(0, len(rows), (1000, len(rows)))]
                s = 'change %+.1f [%+.1f, %+.1f]' % (100 * d.sum() / n.sum(), *np.percentile(b, [2.5, 97.5]))
            print('  %-13s letter error %5.1f%%  %s' % (c, 100 * col(c).sum() / n.sum(), s))


if __name__ == '__main__':
    cmd, w = sys.argv[1:3]
    if cmd == 'sweep':
        sweep(w, sys.argv[3])
    elif cmd == 'score':
        score(w, sys.argv[3], int(sys.argv[4]), int(sys.argv[5]))
    else:
        {'fetch': fetch, 'make': make, 'report': report}[cmd](w)
