import { createResizeObserver } from "@solid-primitives/resize-observer"
import { createVirtualizer } from "@tanstack/solid-virtual"
import { HoverCard } from "@opencode/ui/hover-card"
import type { SessionMessageUser } from "@opencode/client/promise"
import { createOutlineHistory } from "./history"
import { createEffect, createMemo, createSignal, For, onCleanup, Show, type Accessor } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import type { TimelineController } from "../timeline/controller"
import { idle, transition, type Interaction } from "./machine"
import { excerpt, outlineIndex, readingIndex, replyOwner, replyPreview, type Presentation } from "./model"
import "./conversation-outline.css"

type Props = {
  sessionID: string
  reverted?: string
  viewport: HTMLElement
  firstRow: Accessor<number>
  projection: Pick<TimelineController["data"]["projection"], "rows" | "messageByID" | "assistantMessagesByParent">
  pending: (id: string) => boolean
  presentation: Presentation
  following: boolean
  running?: string
  onJump: (id: string) => void
}

export function ConversationOutline(props: Props) {
  const [fits, setFits] = createSignal(false)

  // The probe occupies the actual gutter, including the timeline's 24px inner padding.
  return (
    <div data-component="conversation-outline">
      <div data-slot="outline-gutter" ref={(el) => createResizeObserver(el, ({ width }) => setFits(width >= 56))} />
      <Show when={fits()}>
        <Outline {...props} />
      </Show>
    </div>
  )
}

function Outline(props: Props) {
  const index = createMemo(() => outlineIndex(props.projection.rows(), props.pending))
  const history = createOutlineHistory(props, () => index().ids)

  const ids = createMemo(() => [...history.older().keys(), ...index().ids], [], {
    equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]),
  })

  return (
    <Show when={ids().length > 1}>
      <Rail
        {...props}
        ids={ids()}
        positions={index().positions}
        older={history.older()}
        target={history.target()}
        jump={history.jump}
      />
    </Show>
  )
}

function Rail(
  props: Props & {
    ids: string[]
    positions: number[]
    older: ReadonlyMap<string, SessionMessageUser>
    target?: string
    jump: (id: string) => void
  },
) {
  const language = useLanguage()
  let rail!: HTMLElement
  const [interaction, dispatch] = createSignal<Interaction>(idle)
  const [open, setOpen] = createSignal<string>()
  const [row, setRow] = createSignal(props.firstRow())
  const read = () => setRow(props.firstRow())
  createEffect(read)
  // Read after TanStack has applied the scroll event, outside ScrollView's geometry pass.
  let frame = 0

  const schedule = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(read)
  }

  props.viewport.addEventListener("scroll", schedule, { passive: true })
  onCleanup(() => {
    cancelAnimationFrame(frame)
    props.viewport.removeEventListener("scroll", schedule)
  })
  const indices = createMemo(() => new Map(props.ids.map((id, i) => [id, i])))

  const active = createMemo(() => {
    if (props.target) return indices().get(props.target) ?? -1

    if (props.following) return props.ids.length - 1

    return props.positions.length ? props.older.size + readingIndex(props.positions, row()) : -1
  })

  const focus = createMemo(() => {
    const current = interaction()

    return current.type === "idle" ? undefined : indices().get(current.id)
  })

  const list = createVirtualizer<HTMLElement, HTMLButtonElement>({
    get count() {
      return props.ids.length
    },
    getScrollElement: () => rail,
    get getItemKey() {
      const ids = props.ids

      return (index: number) => ids[index]
    },
    estimateSize: () => 10,
    overscan: 6,
    paddingStart: 4,
    paddingEnd: 4,
  })

  const items = createMemo(() => list.getVirtualItems().map((entry) => String(entry.key)))

  const tabStop = createMemo(() => {
    const index = interaction().type === "keyboard" ? focus() : active()

    return index !== undefined && items().includes(props.ids[index]) ? props.ids[index] : items()[0]
  })

  createEffect(() => {
    const index = active()

    if (index >= 0) list.scrollToIndex(index, { align: "auto" })
  })

  function reset() {
    dispatch(idle)
    setOpen(undefined)
  }

  createEffect(() => {
    if (!open()) return

    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") reset()
    }

    document.addEventListener("keydown", dismiss)
    onCleanup(() => document.removeEventListener("keydown", dismiss))
  })

  function navigate(event: KeyboardEvent, index: number) {
    if (event.key === "Escape") return reset()
    const last = props.ids.length - 1
    const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: last }[event.key]

    if (next === undefined) return
    event.preventDefault()
    event.stopPropagation()
    const target = Math.max(0, Math.min(last, next))
    list.scrollToIndex(target, { align: "auto" })
    requestAnimationFrame(() => {
      if (rail.contains(document.activeElement) || document.activeElement === rail)
        rail.querySelector<HTMLButtonElement>(`[data-index="${target}"]`)?.focus({ preventScroll: true })
    })
  }

  function Preview(input: { id: string }) {
    const question = createMemo(() => {
      const message = props.older.get(input.id) ?? props.projection.messageByID().get(input.id)

      if (message?.type !== "user") return
      const view = props.presentation(message)

      return (
        excerpt(view.displayText ?? message.text) ||
        view.references?.[0]?.name ||
        message.files?.[0]?.name ||
        view.comments[0]?.comment ||
        language.t("common.attachment")
      )
    })

    const owner = createMemo(() => {
      const index = indices().get(input.id)

      if (index === undefined || index < props.older.size || props.projection.assistantMessagesByParent().has(input.id))
        return input.id

      return replyOwner(props.projection.rows(), props.positions[index - props.older.size], props.pending) ?? input.id
    })

    const reply = createMemo(() => replyPreview(props.projection.assistantMessagesByParent().get(owner())))

    return (
      <div class="conversation-outline-preview">
        <p dir="auto">{question()}</p>
        <Show when={!props.older.has(input.id)}>
          <p dir="auto">
            {reply() || language.t(props.running === owner() ? "session.outline.running" : "session.outline.empty")}
          </p>
        </Show>
      </div>
    )
  }

  return (
    <nav
      ref={rail}
      aria-label={language.t("settings.experimental.row.conversationOutline.title")}
      data-scrollable
      data-focus-scope
      tabindex={-1}
      class="no-scrollbar"
      onScroll={() => {
        if (interaction().type !== "keyboard") reset()
      }}
    >
      <div style={{ height: `${list.getTotalSize()}px` }}>
        <For each={items()}>
          {(id) => {
            let button!: HTMLButtonElement
            const index = () => indices().get(id) ?? -1
            const current = () => index() === active()
            const distance = () => Math.abs(index() - (focus() ?? Infinity))
            onCleanup(() => {
              if (document.activeElement === button) rail.focus({ preventScroll: true })

              if (open() === id) reset()
            })

            return (
              <div class="outline-item" style={{ transform: `translateY(${4 + index() * 10}px)` }}>
                <HoverCard
                  placement={language.direction() === "rtl" ? "left-start" : "right-start"}
                  gutter={8}
                  openDelay={120}
                  closeDelay={80}
                  open={open() === id}
                  onOpenChange={(value) => {
                    if (value && focus() === index()) setOpen(id)

                    if (!value && open() === id) setOpen(undefined)
                  }}
                  trigger={
                    <button
                      ref={button}
                      type="button"
                      data-index={index()}
                      tabindex={tabStop() === id ? 0 : -1}
                      aria-label={language.t("session.outline.jump", { index: index() + 1 })}
                      aria-current={current() ? "location" : undefined}
                      aria-busy={props.target === id || undefined}
                      data-distance={Math.min(3, distance())}
                      data-running={props.running === id || undefined}
                      data-reading={(focus() === undefined && current()) || undefined}
                      onPointerEnter={() => dispatch((state) => transition(state, { type: "pointer", id }))}
                      onPointerLeave={() =>
                        dispatch((state) => transition(state, { type: "leave", source: "pointer", id }))
                      }
                      onFocus={() => {
                        if (!button.matches(":focus-visible")) return
                        dispatch((state) => transition(state, { type: "keyboard", id }))
                        setOpen(id)
                      }}
                      onBlur={() => {
                        dispatch((state) => transition(state, { type: "leave", source: "keyboard", id }))

                        if (open() === id) setOpen(undefined)
                      }}
                      onKeyDown={(event) => navigate(event, index())}
                      onClick={() => {
                        setOpen(undefined)
                        props.jump(id)
                      }}
                    >
                      <span />
                    </button>
                  }
                >
                  <Preview id={id} />
                </HoverCard>
              </div>
            )
          }}
        </For>
      </div>
    </nav>
  )
}
