import type { SessionMessageUser } from "@opencode/client/promise"
import { createEffect, createMemo, createResource, createSignal, onCleanup, type Accessor } from "solid-js"
import { useLanguage } from "@/runtime/i18n/language"
import { useServerSDK } from "@/runtime/server/client"
import { useData } from "@/runtime/server/current"
import { showToast } from "@/shell/notifications/toast"
import { olderPrompts, outlineSize, transitionJump, type Jump } from "./history-machine"

export function createOutlineHistory(
  input: {
    sessionID: string
    viewport: HTMLElement
    reverted?: string
    pending: (id: string) => boolean
    onJump: (id: string) => void
  },
  loaded: Accessor<string[]>,
) {
  const sdk = useServerSDK()
  const language = useLanguage()
  const messages = useData().session.message
  const sessionID = input.sessionID
  const lifetime = new AbortController()
  const [state, setState] = createSignal<Jump>({ status: "idle" })

  const target = createMemo(() => {
    const current = state()

    return current.status === "loading" ? current.id : undefined
  })

  // Only the index uses the user filter. Never publish a non-contiguous page into the transcript.
  const source = createMemo(() =>
    messages.more(sessionID) && loaded().length < outlineSize ? (input.reverted ?? "") : false,
  )

  const [directory] = createResource(source, async (reverted) => {
    const prompts: SessionMessageUser[] = []
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(30_000)])
    let cursor: string | undefined

    do {
      const page = await sdk.api.message.list(
        { sessionID, type: "user", order: cursor ? undefined : "desc", limit: outlineSize, cursor },
        { signal },
      )

      signal.throwIfAborted()

      for (const message of page.data) {
        if (message.type !== "user" || (reverted && message.id >= reverted) || input.pending(message.id)) continue
        prompts.push(message)

        if (prompts.length === outlineSize) return prompts.reverse()
      }

      cursor = page.cursor.next ?? undefined
    } while (cursor)

    return prompts.reverse()
  })

  const older = createMemo(() =>
    olderPrompts(
      messages.more(sessionID) && directory.state === "ready" ? (directory() ?? []) : [],
      loaded(),
      input.reverted,
      input.pending,
    ),
  )

  function cancel() {
    setState((current) => transitionJump(current, { type: "cancel" }))
  }

  function jump(id: string) {
    if (target() === id) return
    cancel()

    if (loaded().includes(id)) return input.onJump(id)

    if (!older().has(id)) return
    const request = AbortSignal.timeout(30_000)
    setState((current) => transitionJump(current, { type: "start", id, request }))
  }

  createEffect(() => {
    const current = state()

    if (current.status !== "loading") return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, current.request])
    const id = current.id
    const options = { signal: controller.signal, passive: true }
    input.viewport.addEventListener("wheel", cancel, options)
    input.viewport.addEventListener("pointerdown", cancel, options)
    input.viewport.addEventListener("touchstart", cancel, options)
    document.addEventListener(
      "keydown",
      (event) => {
        if (["Escape", "PageUp", "PageDown", "Home", "End"].includes(event.key)) cancel()
      },
      options,
    )
    onCleanup(() => controller.abort())

    async function reveal() {
      while (!messages.get(sessionID, id)) {
        const first = messages.list(sessionID)[0]?.id

        if (!messages.more(sessionID) || (input.reverted && id >= input.reverted)) return false
        await messages.loadMore(sessionID, { signal })
        signal.throwIfAborted()

        if (messages.list(sessionID)[0]?.id === first && !messages.get(sessionID, id)) return false
      }

      return loaded().includes(id)
    }

    // Start outside the effect's tracking scope: publishing a page must not restart the seek.
    void Promise.resolve()
      .then(reveal)
      .catch(() => false)
      .then((found) => {
        if (controller.signal.aborted || state() !== current) return
        setState(transitionJump(current, { type: "finish", request: current.request }))

        if (!found || current.request.aborted) return showToast({ title: language.t("dialog.jump.openFailed") })
        input.onJump(id)
      })
  })
  onCleanup(() => lifetime.abort())

  return { older, target, jump }
}
