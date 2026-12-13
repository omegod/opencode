export const outlineSize = 20

export type Jump = { status: "idle" } | { status: "loading"; id: string; request: AbortSignal }

type Event =
  | { type: "start"; id: string; request: AbortSignal }
  | { type: "cancel" }
  | { type: "finish"; request: AbortSignal }

export function transitionJump(state: Jump, event: Event): Jump {
  if (event.type === "start") return { status: "loading", id: event.id, request: event.request }

  if (state.status === "idle" || (event.type === "finish" && event.request !== state.request)) return state

  return { status: "idle" }
}

export function olderPrompts<T extends { id: string }>(
  prompts: readonly T[],
  loaded: readonly string[],
  reverted: string | undefined,
  pending: (id: string) => boolean,
) {
  const first = loaded[0]
  const older = new Map<string, T>()

  for (const prompt of prompts) {
    if ((first && prompt.id >= first) || (reverted && prompt.id >= reverted) || pending(prompt.id)) continue
    older.set(prompt.id, prompt)
  }

  return older
}
