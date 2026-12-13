export type Interaction = { type: "idle" } | { type: "pointer" | "keyboard"; id: string }

type Event = Interaction | { type: "leave"; id: string; source: "pointer" | "keyboard" }

export const idle = { type: "idle" } as const

export function transition(state: Interaction, event: Event): Interaction {
  if (event.type === "idle") return idle

  if (event.type === "leave") return state.type === event.source && state.id === event.id ? idle : state

  if (state.type === event.type && state.id === event.id) return state

  return event
}
