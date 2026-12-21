// DSH app-cast/client/{float-geometry,floats}.ts, adapted to Rune logical points.
// Copyright (c) 2026 DeepSeek (MIT, see plugin-computer-use/runtime/LICENSE.deepseek).
function fit(edge, ratio, bounds) {
    const across = Math.min(1, ratio);
    const down = Math.min(1, 1 / ratio);
    const room = Math.min(bounds.width / across, Math.max(0, bounds.height - bounds.top) / down);
    const size = Math.min(Math.max(240, edge), 720, room * 0.6);
    return { width: size * across, height: size * down };
}

function inside(rect, bounds) {
    return { ...rect,
        x: Math.max(0, Math.min(rect.x, bounds.width - rect.width)),
        y: Math.max(bounds.top, Math.min(rect.y, bounds.height - rect.height)),
    };
}

function drawn(panel, bounds) {
    return inside({ ...panel.rect, ...fit(Math.max(panel.rect.width, panel.rect.height), panel.ratio, bounds) }, bounds);
}

function place(shape, shown, bounds, previous) {
    const candidates = previous ? [{ ...previous, ...shape }] : [];
    for (const rect of shown) {
        candidates.push({ ...shape, x: rect.x + rect.width + 8, y: rect.y },
            { ...shape, x: rect.x - shape.width - 8, y: rect.y },
            { ...shape, x: rect.x, y: rect.y + rect.height + 8 },
            { ...shape, x: rect.x, y: rect.y - shape.height - 8 });
    }
    const free = candidates.find((r) => r.x >= 0 && r.y >= bounds.top && r.x + r.width <= bounds.width && r.y + r.height <= bounds.height &&
        !shown.some((s) => r.x < s.x + s.width && s.x < r.x + r.width && r.y < s.y + s.height && s.y < r.y + r.height));
    const step = shown.length * 24;
    return free || inside({ ...shape, x: 160 + step, y: 120 + step }, bounds);
}

function sync(panels, windows, bounds) {
    const next = panels.filter((p) => windows.some((w) => w.id === p.id));
    for (const w of windows) {
        const ratio = w.status === "streaming" && w.window ? w.window.width / w.window.height : 16 / 9;
        const index = next.findIndex((p) => p.id === w.id);
        const prior = next[index];
        if (prior && prior.ratio === ratio) continue;
        if (prior && prior.arrangement === "manual") {
            next[index] = { ...prior, ratio, rect: drawn({ ...prior, ratio }, bounds) };
            continue;
        }
        const rest = next.filter((p) => p !== prior).map((p) => drawn(p, bounds));
        const rect = place(fit(360, ratio, bounds), rest, bounds, prior && prior.rect);
        next[index < 0 ? next.length : index] = { id: w.id, ratio, rect, arrangement: "auto" };
    }
    return next;
}

function resistance(delta) {
    return Math.sign(delta) * 120 * (1 - Math.exp(-Math.abs(delta) / 120));
}

function drag(gesture, dx, dy, ratio, reduced) {
    const start = gesture.start;
    const bounds = gesture.bounds;
    const corner = gesture.corner;
    if (!corner) {
        const x = start.x + dx;
        const y = start.y + dy;
        const kept = inside({ ...start, x, y }, bounds);
        return { kept, drawn: reduced ? kept : { ...kept, x: kept.x + resistance(x - kept.x), y: kept.y + resistance(y - kept.y) } };
    }
    const west = corner === "nw" || corner === "sw";
    const north = corner === "nw" || corner === "ne";
    const x = west ? start.x + start.width : start.x;
    const y = north ? start.y + start.height : start.y;
    const a = Math.min(1, ratio);
    const b = Math.min(1, 1 / ratio);
    const delta = ((west ? -dx : dx) * a + (north ? -dy : dy) * b) / (a * a + b * b);
    const shape = fit(Math.max(start.width, start.height) + delta, ratio, bounds);
    const edge = Math.min(Math.max(shape.width, shape.height), (west ? x : bounds.width - x) / a, (north ? y - bounds.top : bounds.height - y) / b);
    const rect = { x: west ? x - edge * a : x, y: north ? y - edge * b : y, width: edge * a, height: edge * b };
    return { kept: rect, drawn: rect };
}

module.exports = { drawn, sync, drag };
