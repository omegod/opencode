// Local playback of the official CUA cursor cue, including a late first frame.
// Pointer shape and timing: dsh-cua-animations/src/client (DeepSeek, MIT).
const ui = require("@opencode/ui");

function ease(fraction) {
    if (fraction <= 0 || fraction >= 1) return Math.max(0, Math.min(1, fraction));
    // cubic-bezier(0.2, 0, 0.2, 1)
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 10; i++) {
        const mid = (lo + hi) / 2;
        if (mid * (0.6 * (1 - mid) + mid * mid) < fraction) lo = mid;
        else hi = mid;
    }
    return lo * lo * (3 - 2 * lo);
}

function until(cue) {
    if (cue.reducedMotion) return cue.startedAt + 260;
    return cue.startedAt + cue.travelMs + Math.max(275 + cue.dragMs, 880 + cue.holdMs * 2);
}

function draw(item, rect, now) {
    const cue = item.pointer.data;
    const area = item.pointer.rect || { x: 0, y: 0 };
    const sx = rect.width / item.window.width;
    const sy = rect.height / item.window.height;
    const elapsed = Math.max(0, now - cue.startedAt);
    const travel = cue.reducedMotion || !cue.travelMs ? 1 : ease(elapsed / cue.travelMs);
    const contact = cue.travelMs + 75;
    const start = cue.reducedMotion ? 200 : contact + 200;
    const duration = Math.max(60, cue.dragMs);
    const slide = cue.reducedMotion ? Number(elapsed >= start) : ease((elapsed - start) / duration);
    const x = (area.x + cue.fromX + travel * (cue.x - cue.fromX) + slide * (cue.toX - cue.x)) * sx;
    const y = (area.y + cue.fromY + travel * (cue.y - cue.fromY) + slide * (cue.toY - cue.y)) * sy;
    const shapes = [];
    const dragging = cue.toX !== cue.x || cue.toY !== cue.y;
    if (dragging && (cue.reducedMotion ? elapsed < 260 : slide > 0 && slide < 1)) {
        shapes.push({ kind: "line", color: "accent", width: 1.5, dash: [5, 4],
            from: [(area.x + cue.x) * sx, (area.y + cue.y) * sy], to: [(area.x + cue.toX) * sx, (area.y + cue.toY) * sy] });
    }
    const second = contact + cue.holdMs + 118.5;
    const down = cue.clicks && (cue.reducedMotion ? elapsed < 200 : elapsed >= cue.travelMs &&
        (elapsed < (dragging ? start + duration : contact + cue.holdMs) || (cue.clicks > 1 && elapsed >= second - 58.5 && elapsed < second + cue.holdMs)));
    const size = down ? 18 : 21;
    const rings = [];
    for (let i = 0; i < Math.min(cue.clicks, 2); i++) {
        const f = cue.reducedMotion ? elapsed / 200 : (elapsed - (i ? second : contact)) / 680;
        if (f < 0 || f >= 1) continue;
        rings.push(ui.box({ key: `ring-${i}`, pin: { left: (area.x + cue.x) * sx - 21, top: (area.y + cue.y) * sy - 21 },
            radius: 21, w: 42, h: 42, border: "accent", borderWidth: 2, opacity: cue.reducedMotion ? 1 : 0.8 * (1 - f), scale: cue.reducedMotion ? 1 : 0.15 + 0.85 * f }));
    }
    return ui.box({ key: "pointer", w: "full", h: "full", pin: { top: 0, left: 0 } }, [
        shapes.length > 0 && ui.canvas({ key: "trace", pin: { left: 0, top: 0 }, w: rect.width, h: rect.height, shapes }),
        ...rings,
        ui.canvas({ key: "tip", pin: { left: x - 2, top: y - 2 }, w: size, h: size, viewBox: [40, 40], shapes: [{
            kind: "path", stroke: "#f0f6ff", strokeWidth: 2.8,
            gradient: { kind: "linear", from: [0, 0], to: [30, 35], stops: [{ offset: 0, color: "#2855a1" }, { offset: 0.6, color: "#3972cb" }, { offset: 1, color: "#6096e4" }] },
            d: "M4.833 7.652Q3 3 7.652 4.833L30.883 13.984Q36 16 30.945 18.167L24.941 20.739Q22 22 20.739 24.941L18.167 30.945Q16 36 13.984 30.883Z",
        }] }),
    ]);
}

module.exports = { draw, until };
