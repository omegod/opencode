import { createMemo, onCleanup, onMount, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { Icon } from "@opencode/ui/icon"
import { useAutomationSource } from "@/automations/source"
import { useCommand } from "@/shell/commands/command"
import { useSettingsCommand } from "@/settings/command"
import { useLanguage } from "@/runtime/i18n/language"
import { useLayout } from "@/shell/state/layout"
import type { Tab } from "@/shell/tabs/tabs"
import { ProjectTabList } from "./project-tab-list"

// Sidebar shell for grouped vertical tabs. When appearance.groupTabsByProject is on it replaces the
// whole vertical sidebar content (Home, Search sessions, New Session, Settings, then the grouped
// list), so grouped mode keeps its own rows and never renders the upstream flat top group.
export function ProjectGroupSidebar(props: {
  tabs: Tab[]
  currentTab: Tab | undefined
  onHome: () => void
  onNewSession: () => void
  onNavigate: (tab: Tab, el?: HTMLDivElement) => void
  onClose: (tab: Tab) => void
  onReorder: (keys: string[]) => void
}) {
  const [fades, setFades] = createStore({ top: false, bottom: false })
  let scrollRef!: HTMLDivElement
  let contentRef!: HTMLDivElement

  const updateFades = () => {
    setFades("top", scrollRef.scrollTop > 1)
    setFades("bottom", scrollRef.scrollTop + scrollRef.clientHeight < scrollRef.scrollHeight - 1)
  }

  onMount(() => {
    const observer = new ResizeObserver(updateFades)
    observer.observe(scrollRef)
    observer.observe(contentRef)
    onCleanup(() => observer.disconnect())
    updateFades()
  })

  // Fade only the list content. Backdrop-filter overlays also composite the translucent shell,
  // creating visible bands over the native window vibrancy.
  const scrollMask = createMemo(() => {
    if (!fades.top && !fades.bottom) return

    const gradient = fades.top
      ? fades.bottom
        ? "linear-gradient(to bottom, transparent 0, black 24px, black calc(100% - 24px), transparent 100%)"
        : "linear-gradient(to bottom, transparent 0, black 24px, black 100%)"
      : "linear-gradient(to bottom, black 0, black calc(100% - 24px), transparent 100%)"

    return { "-webkit-mask-image": gradient, "mask-image": gradient }
  })

  return (
    <div data-tab-grouped="true" class="flex min-h-0 flex-1 flex-col">
      <div class="flex w-full shrink-0 flex-col gap-1">
        <ProjectGroupSidebarHome onToggle={props.onHome} />
        <ProjectGroupSidebarNewSession onNew={props.onNewSession} />
        <ProjectGroupSidebarSearch />
        <ProjectGroupSidebarAutomations />
        <ProjectGroupSidebarSettings />
      </div>
      <div class="h-4 w-full shrink-0" aria-hidden="true" />
      <div class="relative flex min-h-0 flex-1 flex-col">
        {/* Deliberately no [app-region:no-drag] here. app-region is inherited in Chromium 152+, and
            the rows' unclipped no-drag rects would punch the draggable spacer above the list out of
            the window hit-test region as soon as the list scrolls. The container sits outside every
            drag region, so it needs no exclusion. */}
        <div
          ref={scrollRef}
          onScroll={updateFades}
          style={scrollMask()}
          class="no-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto overflow-x-hidden pb-4 [scroll-padding-block-end:16px]"
        >
          <div ref={contentRef}>
            <ProjectTabList
              tabs={props.tabs}
              currentTab={props.currentTab}
              showSessionTime
              onNavigate={props.onNavigate}
              onClose={props.onClose}
              onReorder={props.onReorder}
            />
          </div>
        </div>
      </div>
    </div>
  )
}

function ProjectGroupSidebarHome(props: { onToggle: () => void }) {
  const layout = useLayout()
  const command = useCommand()
  const language = useLanguage()

  return (
    <button
      type="button"
      data-titlebar-tab-action
      data-action="vertical-tabs-home"
      data-state={layout.route().type === "home" ? "pressed" : undefined}
      class="group flex h-7 w-full shrink-0 items-center gap-1.5 rounded-[6px] ps-1.5 pe-2 text-[13px] leading-4 text-v2-text-text-base"
      onClick={props.onToggle}
      aria-label={language.t("home.title")}
      aria-pressed={layout.route().type === "home"}
    >
      <Icon name="grid-plus" class="shrink-0" />
      <span class="min-w-0 truncate">{language.t("home.title")}</span>
      <span class="ms-auto min-w-0 truncate text-[11px] leading-text-compact text-v2-text-text-faint" aria-hidden="true">
        <bdi dir="ltr">{command.keybind("home.toggle")}</bdi>
      </span>
    </button>
  )
}

function ProjectGroupSidebarSearch() {
  const command = useCommand()
  const language = useLanguage()

  return (
    <button
      type="button"
      data-titlebar-tab-action
      data-action="vertical-tabs-search"
      class="group flex h-7 w-full shrink-0 items-center gap-1.5 rounded-[6px] ps-1.5 pe-2 text-[13px] leading-4 text-v2-text-text-base"
      onClick={() => command.trigger("sessions.search")}
      aria-label={language.t("command.session.search")}
    >
      <Icon name="magnifying-glass" class="shrink-0" />
      <span class="min-w-0 truncate">{language.t("command.session.search")}</span>
      <span class="ms-auto min-w-0 truncate text-[11px] leading-text-compact text-v2-text-text-faint" aria-hidden="true">
        <bdi dir="ltr">{command.keybind("sessions.search")}</bdi>
      </span>
    </button>
  )
}

function ProjectGroupSidebarAutomations() {
  const layout = useLayout()
  const command = useCommand()
  const language = useLanguage()
  const automations = useAutomationSource()

  return (
    <button
      type="button"
      data-titlebar-tab-action
      data-action="vertical-tabs-automations"
      data-state={layout.route().type === "automations" ? "pressed" : undefined}
      class="group flex h-7 w-full shrink-0 items-center gap-1.5 rounded-[6px] ps-1.5 pe-2 text-[13px] leading-4 text-v2-text-text-base"
      onClick={() => command.trigger("automations.open")}
      aria-label={language.t("automations.title")}
      aria-pressed={layout.route().type === "automations"}
    >
      <Icon name="clock" class="shrink-0" />
      <span class="min-w-0 truncate">{language.t("automations.title")}</span>
      <Show when={automations.active() > 0}>
        <span class="ms-auto shrink-0 text-[11px] leading-text-compact text-v2-text-text-faint">
          {automations.active()}
        </span>
      </Show>
      <span
        class="min-w-0 truncate text-[11px] leading-text-compact text-v2-text-text-faint"
        classList={{ "ms-auto": automations.active() === 0 }}
        aria-hidden="true"
      >
        <bdi dir="ltr">{command.keybind("automations.open")}</bdi>
      </span>
    </button>
  )
}

function ProjectGroupSidebarNewSession(props: { onNew: () => void }) {
  const command = useCommand()
  const language = useLanguage()

  return (
    <button
      type="button"
      data-titlebar-tab-action
      data-action="vertical-tabs-new-session"
      class="group flex h-7 w-full shrink-0 items-center gap-1.5 rounded-[6px] ps-1.5 pe-2 text-[13px] leading-4 text-v2-text-text-base"
      onClick={props.onNew}
      aria-label={language.t("command.session.new")}
    >
      <Icon name="edit" class="shrink-0" />
      <span class="min-w-0 truncate">{language.t("command.session.new")}</span>
      <span class="ms-auto min-w-0 truncate text-[11px] leading-text-compact text-v2-text-text-faint" aria-hidden="true">
        <bdi dir="ltr">{command.keybind("tab.new")}</bdi>
      </span>
    </button>
  )
}

function ProjectGroupSidebarSettings() {
  const layout = useLayout()
  const command = useCommand()
  const language = useLanguage()
  const show = useSettingsCommand()

  return (
    <button
      type="button"
      data-titlebar-tab-action
      data-action="vertical-tabs-settings"
      data-state={layout.route().type === "settings" ? "pressed" : undefined}
      class="group flex h-7 w-full shrink-0 items-center gap-1.5 rounded-[6px] ps-1.5 pe-2 text-[13px] leading-4 text-v2-text-text-base"
      onClick={show}
      aria-label={language.t("sidebar.settings")}
      aria-pressed={layout.route().type === "settings"}
    >
      <Icon name="settings-gear" class="shrink-0" />
      <span class="min-w-0 truncate">{language.t("sidebar.settings")}</span>
      <span class="ms-auto min-w-0 truncate text-[11px] leading-text-compact text-v2-text-text-faint" aria-hidden="true">
        <bdi dir="ltr">{command.keybind("settings.open")}</bdi>
      </span>
    </button>
  )
}
