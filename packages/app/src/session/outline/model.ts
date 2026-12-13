import type { SessionMessageAssistant, SessionMessageUser } from "@opencode/client/promise"
import type { TimelineRow } from "@opencode/session-ui/timeline/projection"
import { Predicate } from "effect"

// Row positions are only coordinates. A prepend changes every position, but never the prompt identity.
export function outlineIndex(rows: readonly TimelineRow.TimelineRow[], pending: (id: string) => boolean) {
  const ids: string[] = []
  const positions: number[] = []
  rows.forEach((row, index) => {
    if (!Predicate.isTagged(row, "UserMessage") || pending(row.userMessageID)) return
    ids.push(row.userMessageID)
    positions.push(index)
  })

  return { ids, positions }
}

export function readingIndex(positions: readonly number[], row: number) {
  let start = 0
  let end = positions.length

  while (start < end) {
    const middle = (start + end) >>> 1

    if (positions[middle] <= row) start = middle + 1
    else end = middle
  }

  return Math.max(0, start - 1)
}

// Consecutive prompts can share the reply to the last one. Never cross a rendered answer or notice.
export function replyOwner(
  rows: readonly TimelineRow.TimelineRow[],
  position: number,
  pending: (id: string) => boolean,
) {
  let owner = rows[position]?.userMessageID

  for (let i = position + 1; i < rows.length; i++) {
    const row = rows[i]

    if (Predicate.isTagged(row, "TurnGap")) continue

    if (!Predicate.isTagged(row, "UserMessage") || pending(row.userMessageID)) break
    owner = row.userMessageID
  }

  return owner
}

export type Presentation = (message: SessionMessageUser) => {
  displayText?: string
  references?: readonly { name: string }[]
  comments: readonly { comment?: string }[]
}

export function excerpt(text: string) {
  const value = text
    .trim()
    .split(/\n\s*\n/u, 2)
    .map((part) => part.replace(/\s+/gu, " ").trim())
    .join("\n")

  return value.length <= 220 ? value : `${value.slice(0, 217).trimEnd()}...`
}

export function replyPreview(messages: readonly SessionMessageAssistant[] | undefined) {
  let text = ""

  for (const message of messages ?? []) {
    for (const part of message.content) {
      if (part.type !== "text" || !part.text.trim()) continue
      text = excerpt(text ? `${text}\n\n${part.text}` : part.text)

      if (text.includes("\n") || text.length >= 220) return text
    }
  }

  return text
}
