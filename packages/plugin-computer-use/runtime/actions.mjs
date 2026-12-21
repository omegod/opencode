// Same arguments and key notation as DSH's client/actions/ActionRow.tsx. Only inspected results go to the model.
import { cuaActionModel } from "./bin/action-model.ts"
import { keyChord, modifiedLabel } from "./bin/key-notation.ts"
import { de, en, es, fr, ja, pt, ru, zh } from "./bin/locales.ts"

export function presentation(locale) {
  const dict = new Map(Object.entries({ de, en, es, fr, ja, pt, ru, zh, zht: zh })).get(locale.split("-")[0]) ?? en
  const axis = (lines, positive, negative) => {
    if (!lines) return ""
    const count = Math.abs(lines)
    return dict[`scroll.${lines > 0 ? positive : negative}.${count === 1 ? "one" : "other"}`].replace("{count}", String(count))
  }
  function summary(detail) {
    switch (detail.type) {
      case "keys": return keyChord(detail.modifiers, detail.key, "macos")
      case "text": return dict["detail.quoted"].replace("{text}", () => detail.text)
      case "plain": return detail.text
      case "scroll": {
        const first = axis(detail.y, "up", "down")
        const second = axis(detail.x, "left", "right")
        return first && second ? dict["detail.pair"].replace("{first}", first).replace("{second}", second) : first + second
      }
      default: return ""
    }
  }
  return (action) => {
    const model = cuaActionModel({ complete: () => true, value: (key) => action[key], text: (key) => action[key] })
    const label = model.kind ? dict[`action.${model.kind}`] : dict["row.title"]
    return { ...action, title: modifiedLabel(model.modifiers, label, "macos"), detail: summary(model.detail) }
  }
}
