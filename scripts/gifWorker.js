const PALETTE_SAMPLES = 16;
const DIFF_THRESHOLD = 500;
const QUANTIZE_FORMAT = "rgb444";

function fitSize(width, height, maxSize) {
    const scale = Math.min(1, maxSize / Math.max(width, height));
    return [
        Math.max(1, Math.round(width * scale)),
        Math.max(1, Math.round(height * scale)),
    ];
}

function createEncoder(width, height, samples) {
    const all = new Uint8ClampedArray(samples.reduce((a, s) => a + s.length, 0));
    let offset = 0;
    for (const s of samples) {
        all.set(s, offset);
        offset += s.length;
    }
    const palette = gifenc.quantize(all, 255, { format: QUANTIZE_FORMAT });
    const transparentIndex = palette.length;
    const fullPalette = [...palette, [0, 0, 0]];
    const pr = palette.map((c) => c[0]), pg = palette.map((c) => c[1]), pb = palette.map((c) => c[2]);
    const cache = new Int16Array(65536).fill(-1);
    const nearest = (r, g, b) => {
        let best = 0;
        let bestDist = Infinity;
        for (let i = 0; i < pr.length; i++) {
            const d = (r - pr[i]) ** 2 + (g - pg[i]) ** 2 + (b - pb[i]) ** 2;
            if (d < bestDist) {
                bestDist = d;
                best = i;
            }
        }
        return best;
    };
    const gif = gifenc.GIFEncoder();
    let shown = null;

    return {
        addFrame(rgba, delayCs) {
            const first = !shown;
            const index = new Uint8Array(width * height);
            if (first) shown = new Uint8Array(width * height);
            for (let i = 0, p = 0; i < index.length; i++, p += 4) {
                const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
                const key = ((r << 8) & 0xf800) | ((g << 3) & 0x7e0) | (b >> 3);
                let next = cache[key];
                if (next < 0) next = cache[key] = nearest(r, g, b);
                if (first) {
                    index[i] = shown[i] = next;
                    continue;
                }
                const prev = shown[i];
                if (next === prev) {
                    index[i] = transparentIndex;
                    continue;
                }
                const prevDist = (r - pr[prev]) ** 2 + (g - pg[prev]) ** 2 + (b - pb[prev]) ** 2;
                const nextDist = (r - pr[next]) ** 2 + (g - pg[next]) ** 2 + (b - pb[next]) ** 2;
                if (prevDist <= nextDist + DIFF_THRESHOLD) {
                    index[i] = transparentIndex;
                } else {
                    index[i] = shown[i] = next;
                }
            }
            gif.writeFrame(index, width, height, {
                palette: first ? fullPalette : undefined,
                delay: delayCs * 10,
                transparent: !first,
                transparentIndex,
                dispose: 1,
            });
        },
        finish() {
            gif.finish();
            return gif.bytes();
        },
    };
}

function done(encoder) {
    const bytes = encoder.finish();
    postMessage({ type: "done", bytes }, [bytes.buffer]);
}

async function decode({ buffer, maxSize, maxFps }) {
    if (typeof VideoDecoder === "undefined" || typeof OffscreenCanvas === "undefined") return false;
    const input = new Mediabunny.Input({
        source: new Mediabunny.BufferSource(buffer),
        formats: [Mediabunny.MP4],
    });
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) return false;

    const start = await track.getFirstTimestamp();
    const end = await track.computeDuration();
    const length = Math.max(end - start, 0.001);
    const [width, height] = fitSize(track.displayWidth, track.displayHeight, maxSize);
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const sink = new Mediabunny.VideoSampleSink(track);
    const grab = (sample) => {
        sample.draw(ctx, 0, 0, width, height);
        sample.close();
        return ctx.getImageData(0, 0, width, height).data;
    };
    const cs = (t) => Math.round((t - start) * 100);

    const times = [];
    for (let i = 0; i < PALETTE_SAMPLES; i++) times.push(start + (length * (i + 0.5)) / PALETTE_SAMPLES);
    const samples = [];
    for await (const sample of sink.samplesAtTimestamps(times)) {
        if (sample) samples.push(grab(sample));
    }
    if (!samples.length) return false;
    const encoder = createEncoder(width, height, samples);

    const step = 1 / maxFps;
    let next = -Infinity;
    let pending = null;
    let pendingTime = 0;
    let lastEnd = start;
    let lastProgress = 0;
    for await (const sample of sink.samples()) {
        const t = sample.timestamp;
        lastEnd = Math.max(lastEnd, t + sample.duration);
        if (t < next - 0.002) {
            sample.close();
            continue;
        }
        next = t - next > step ? t + step : next + step;
        const rgba = grab(sample);
        if (pending) encoder.addFrame(pending, Math.max(2, cs(t) - cs(pendingTime)));
        pending = rgba;
        pendingTime = t;
        const progress = (t - start) / length;
        if (progress - lastProgress >= 0.01) {
            lastProgress = progress;
            postMessage({ type: "progress", value: progress });
        }
    }
    if (!pending) return false;
    encoder.addFrame(pending, Math.max(2, cs(lastEnd) - cs(pendingTime)));
    done(encoder);
    return true;
}

let encoder = null;

onmessage = async (e) => {
    const m = e.data;
    try {
        if (m.type === "decode") {
            let ok = false;
            try {
                ok = await decode(m);
            } catch (err) {
                console.warn("GIF: decoding failed, using fallback", err);
            }
            if (!ok) postMessage({ type: "unsupported" });
        } else if (m.type === "start") {
            encoder = createEncoder(m.width, m.height, m.samples.map((s) => new Uint8ClampedArray(s)));
        } else if (m.type === "frame") {
            encoder.addFrame(new Uint8ClampedArray(m.rgba), m.delayCs);
        } else if (m.type === "end") {
            done(encoder);
        }
    } catch (err) {
        postMessage({ type: "error", message: String(err && err.stack || err) });
    }
};
