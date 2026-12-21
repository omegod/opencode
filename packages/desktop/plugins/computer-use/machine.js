// A window owns a connection only for the local session it explicitly attached.
const off = { kind: "off" };
const empty = { kind: "empty" };
const retries = [0.25, 0.5, 1, 2];

function remaining(request, now) {
    return Math.max(0, Math.ceil((request.expiresAt - now) / 1000));
}

function step(state, event) {
    if (event.type === "enable") {
        const target = event.target;
        return [{ kind: "connecting", target, attempt: 0 }, [{ method: "connect", target, input: event.preferences }]];
    }
    if (!state.target || state.target !== event.target) return [state, []];
    const target = state.target;
    if (event.type === "loading" && state.kind === "connecting") {
        const delay = retries[state.attempt];
        if (delay == null) return step(state, { type: "failed", target });
        return [{ ...state, attempt: state.attempt + 1 }, [{ method: "retry", target, input: event.input, delay }]];
    }
    if (event.type === "disable" || event.type === "failed") {
        const effects = [{ method: "disconnect", target }];
        if (event.type === "failed") effects.push({ method: "error", message: event.message });
        return [off, effects];
    }
    if (event.type === "connected" && state.kind === "connecting") {
        return [{ kind: "ready", target, status: event.status, apps: [], card: empty }, [{ method: "sync", target }]];
    }
    if (state.kind !== "ready" && state.kind !== "updating") return [state, []];
    if (event.type === "settings" && state.kind === "ready") {
        return [{ ...state, kind: "updating" }, [{ method: "settings", input: event.input, target }]];
    }
    if (event.type === "updated") return [{ ...state, kind: "ready", status: event.status }, []];
    const card = state.card;
    if (event.type === "snapshot") {
        const request = event.data.requests[0];
        const next = !request ? empty : card.key === request.key ? card : request.timed && request.expiresAt ? {
            kind: "countdown", key: request.key, question: request.question, remember: false,
            expiresAt: request.expiresAt, seconds: remaining(request, event.now),
        } : { kind: "review", key: request.key, question: request.question, remember: false };
        const current = { ...state, card: next, apps: event.data.apps };
        if (next.kind === "countdown" && event.attended) return step(current, { type: "hold", target });
        return [current, [{ method: "schedule", target }]];
    }
    if (card.kind === "empty" || card.kind === "answering") return [state, []];
    if (event.type === "tick" && card.kind === "countdown") {
        const seconds = remaining(card, event.now);
        return [{ ...state, card: { ...card, seconds } }, seconds ? [] : [{ method: "sync", target }]];
    }
    if (event.type === "hold" || event.type === "remember") {
        const effects = card.kind === "countdown" ? [{ method: "hold", target, input: { key: card.key } }, { method: "schedule", target }] : [];
        return [{ ...state, card: { kind: "review", key: card.key, question: card.question, remember: event.type === "remember" ? event.value : card.remember } }, effects];
    }
    if (event.type === "answer" && event.key === card.key) {
        return [{ ...state, card: { ...card, kind: "answering" } }, [{ method: "answer", target, input: { key: card.key, label: event.label } }]];
    }
    return [state, []];
}

module.exports = { off, step };
